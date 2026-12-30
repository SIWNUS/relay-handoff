import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface Change { file: string; function?: string; line?: number; time: string }
export interface Finding { topic: string; text: string; time: string }
export interface TestRun { name: string; result: "pass" | "fail" | "skip"; detail?: string; time: string }

export interface Handoff {
  id: string;
  key: string;
  task: string;
  research: string[];
  findings: Finding[];
  plan: string;
  changes: Change[];
  tests: TestRun[];
  git_commit: string | null;
  file_hashes: Record<string, string>;
  created: string;
  updated: string;
}

export interface SaveInput {
  task: string;
  research?: string[];
  findings?: { topic: string; text: string }[];
  plan?: string;
  changes?: { file: string; function?: string; line?: number; time?: string }[];
  tests?: { name: string; result: "pass" | "fail" | "skip"; detail?: string }[];
  files?: string[];
}

export interface Match {
  handoff: Handoff;
  score: number;
  stale: { changed: string[]; missing: string[] };
}

export const MAX_MATCHES = 3;
export const FIELD_CAP = 160;

const STOP = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "was", "are", "how", "what", "why", "fix", "add"]);

export function projectRoot(): string {
  return path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
}

export function taskKey(task: string): string {
  return task.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function relPath(root: string, p: string): string {
  return path.relative(root, path.resolve(root, p)).split(path.sep).join("/");
}

export function hashFile(abs: string): string | null {
  try {
    return createHash("sha256").update(readFileSync(abs)).digest("hex");
  } catch {
    return null;
  }
}

/** .handoff/ ignores itself, so git and code search skip our own logs. */
export function ensureStateDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
}

export function gitHead(root: string): string | null {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, stdio: ["ignore", "pipe", "ignore"] })
      .toString().trim() || null;
  } catch {
    return null;
  }
}

function tokens(s: string): string[] {
  return taskKey(s).split(" ").filter((t) => t.length > 1 && !STOP.has(t));
}

function cap(s: string, n = FIELD_CAP): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? one.slice(0, n - 1) + "…" : one;
}

export class Store {
  readonly root: string;
  readonly file: string;

  constructor(root = projectRoot()) {
    this.root = root;
    this.file = path.join(root, ".handoff", "handoffs.json");
  }

  load(): Handoff[] {
    if (!existsSync(this.file)) return [];
    return JSON.parse(readFileSync(this.file, "utf8")) as Handoff[];
  }

  private write(all: Handoff[]): void {
    ensureStateDir(path.dirname(this.file));
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 1));
    renameSync(tmp, this.file);
  }

  save(input: SaveInput, now = new Date().toISOString()): Handoff {
    const all = this.load();
    const key = taskKey(input.task);
    if (!key) throw new Error("task must contain words");
    let h = all.find((x) => x.key === key);
    if (!h) {
      h = {
        id: randomUUID().slice(0, 8), key, task: input.task.trim(), research: [], findings: [], plan: "",
        changes: [], tests: [], git_commit: null, file_hashes: {}, created: now, updated: now,
      };
      all.push(h);
    }
    h.task = input.task.trim();

    for (const r of input.research ?? []) if (!h.research.includes(r)) h.research.push(r);

    // Newer findings replace older ones on the same topic.
    for (const f of input.findings ?? []) {
      const t = taskKey(f.topic);
      h.findings = h.findings.filter((o) => taskKey(o.topic) !== t);
      h.findings.push({ topic: f.topic, text: f.text, time: now });
    }

    if (input.plan !== undefined) h.plan = input.plan;

    for (const c of input.changes ?? []) {
      const file = relPath(this.root, c.file);
      h.changes = h.changes.filter((o) => !(o.file === file && o.function === c.function && o.line === c.line));
      h.changes.push({ file, function: c.function, line: c.line, time: c.time ?? now });
    }

    for (const t of input.tests ?? []) {
      h.tests = h.tests.filter((o) => o.name !== t.name);
      h.tests.push({ ...t, time: now });
    }

    // Snapshot: hash every tracked file as it is right now.
    const tracked = new Set([...Object.keys(h.file_hashes), ...h.changes.map((c) => c.file),
      ...(input.files ?? []).map((f) => relPath(this.root, f)),
      // Files named as research count too, or a finding would stay FRESH after its source changed.
      ...h.research.map((r) => relPath(this.root, r.replace(/(:\d+(-\d+)?)+$/, "")))]);
    h.file_hashes = {};
    for (const f of tracked) {
      if (/^\.(git|handoff)\//.test(f)) continue; // changes on its own: would mark findings STALE for nothing
      const hash = hashFile(path.resolve(this.root, f));
      if (hash) h.file_hashes[f] = hash;
    }
    h.git_commit = gitHead(this.root);
    h.updated = now;
    this.write(all);
    return h;
  }

  /** One record, by id or by the exact task title. */
  get(ref: string): Handoff | undefined {
    const all = this.load();
    return all.find((h) => h.id === ref.trim()) ?? all.find((h) => h.key === taskKey(ref));
  }

  staleness(h: Handoff): Match["stale"] {
    const changed: string[] = [];
    const missing: string[] = [];
    for (const [f, hash] of Object.entries(h.file_hashes)) {
      const now = hashFile(path.resolve(this.root, f));
      if (now === null) missing.push(f);
      else if (now !== hash) changed.push(f);
    }
    return { changed, missing };
  }

  find(query: string, limit = MAX_MATCHES): Match[] {
    const raw = taskKey(query).split(" ").filter(Boolean);
    let q = tokens(query);
    if (!q.length && raw.length) q = raw; // only stopwords: search them, don't return "recent"
    const all = this.load();
    const byId = all.find((h) => h.id === query.trim()); // agents pass ids around
    if (byId) return [{ handoff: byId, score: Infinity, stale: this.staleness(byId) }];
    const scored = all.map((h) => {
      let score = 0;
      if (q.length) {
        const task = new Set(tokens(h.task));
        const files = new Set(h.changes.flatMap((c) => tokens(`${c.file} ${c.function ?? ""}`)));
        const body = new Set(tokens([h.plan, ...h.research, ...h.findings.map((f) => `${f.topic} ${f.text}`),
          ...h.tests.map((t) => t.name)].join(" ")));
        for (const t of q) score += (task.has(t) ? 3 : 0) + (files.has(t) ? 2 : 0) + (body.has(t) ? 1 : 0);
      } else score = 1; // truly empty query: most recent
      return { h, score };
    }).filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.h.updated.localeCompare(a.h.updated));
    return scored.slice(0, Math.min(limit, MAX_MATCHES))
      .map(({ h, score }) => ({ handoff: h, score, stale: this.staleness(h) }));
  }
}

export function formatMatch(m: Match, i: number): string {
  const h = m.handoff;
  const st = m.stale.changed.length || m.stale.missing.length
    ? `STALE (${cap([...m.stale.changed.map((f) => `${f} changed`), ...m.stale.missing.map((f) => `${f} missing`)].join(", "), 120)})`
    : "FRESH";
  const lines = [cap(`[${i + 1}] ${cap(h.task, 80)} — id ${h.id}, ${h.updated.slice(0, 16)}, ${st}`)];
  if (h.git_commit) lines.push(`commit ${h.git_commit.slice(0, 8)}`);
  if (h.changes.length) {
    lines.push("changes: " + cap(h.changes.map((c) => [c.file, c.function, c.line].filter((x) => x !== undefined).join(":")).join(", ")));
  }
  for (const f of h.findings.slice(-3)) lines.push(`finding ${cap(f.topic, 40)}: ${cap(f.text, 120)}`);
  if (h.plan) lines.push("plan: " + cap(h.plan));
  if (h.tests.length) {
    const n = (r: string) => h.tests.filter((t) => t.result === r).length;
    const failed = h.tests.filter((t) => t.result === "fail").map((t) => t.name);
    lines.push(`tests: ${n("pass")} pass, ${n("fail")} fail, ${n("skip")} skip` + (failed.length ? ` (${cap(failed.join(", "), 80)})` : ""));
  }
  return lines.join("\n");
}
