// `relay-handoff stats`: what real sessions in this project used, with the tool on, off, or before install.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { measure, sessionFiles, type Measure } from "./metrics.js";

export type Group = "on" | "off" | "before install";
export interface Session extends Measure { id: string; group: Group; stops: number }

const same = (a: string, b: string) => {
  const n = (p: string) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  return n(a) === n(b);
};

function cwdOf(file: string): string | null {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(65536);
    const head = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
    const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(head);
    return m ? JSON.parse(m[1]) : null;
  } finally {
    closeSync(fd);
  }
}

/** Transcripts of sessions started in `root`, found by the cwd they record. */
function transcripts(root: string, projects: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const dir of existsSync(projects) ? readdirSync(projects) : []) {
    const full = path.join(projects, dir);
    if (!statSync(full).isDirectory()) continue;
    for (const f of readdirSync(full).filter((f) => f.endsWith(".jsonl"))) {
      const cwd = cwdOf(path.join(full, f));
      if (cwd && same(cwd, root)) found.set(f.slice(0, -6), path.join(full, f));
    }
  }
  return found;
}

export function collect(root: string, projects = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude"), "projects")): Session[] {
  const state = path.join(root, ".handoff");
  const log = path.join(state, "sessions.jsonl");
  const recorded = new Map<string, { enabled: boolean; time: string }>();
  if (existsSync(log)) for (const line of readFileSync(log, "utf8").split("\n").filter(Boolean)) {
    try { const e = JSON.parse(line); recorded.set(e.session, e); } catch {}
  }
  const config = path.join(state, "config.json");
  const installed = existsSync(config) ? statSync(config).birthtimeMs : Infinity;
  const limits = path.join(state, "limits");
  const stopLogs = existsSync(limits) ? readdirSync(limits).filter((f) => f.endsWith(".jsonl") && readFileSync(path.join(limits, f), "utf8").includes('"k":"stop"')) : [];

  const out: Session[] = [];
  for (const [id, file] of transcripts(root, projects)) {
    const seen = recorded.get(id);
    const group: Group | null = seen ? (seen.enabled ? "on" : "off") : statSync(file).mtimeMs < installed ? "before install" : null;
    if (!group) continue; // after install but the hook didn't run: unknown, so don't guess
    const m = measure(sessionFiles(file));
    if (m.fresh) out.push({ id, group, stops: stopLogs.filter((f) => f.startsWith(id)).length, ...m });
  }
  return out;
}

function pct(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
}

export function report(sessions: Session[]): string {
  if (!sessions.length) return "no sessions recorded yet for this project";
  const groups = (["on", "off", "before install"] as Group[]).filter((g) => sessions.some((s) => s.group === g));
  const row = (label: string, f: (g: Session[]) => string) => `${label.padEnd(26)}${groups.map((g) => f(sessions.filter((s) => s.group === g)).padStart(22)).join("")}`;
  const spread = (k: "fresh" | "cacheRead" | "filesRead" | "agents") => (g: Session[]) => {
    const v = g.map((s) => s[k]);
    return `${pct(v, 0.5).toLocaleString("en-US")} / ${pct(v, 0.9).toLocaleString("en-US")}`;
  };
  const total = (k: "finds" | "findHits" | "stops") => (g: Session[]) => String(g.reduce((a, s) => a + s[k], 0));
  return [
    row("per session (median / p90)", (g) => g[0].group),
    row("sessions", (g) => String(g.length)),
    row("fresh tokens", spread("fresh")),
    row("cache read tokens", spread("cacheRead")),
    row("files read", spread("filesRead")),
    row("agents", spread("agents")),
    row("cost USD (median)", (g) => {
      const c = g.flatMap((s) => (s.cost === null ? [] : [s.cost]));
      return c.length ? `${pct(c, 0.5).toFixed(3)} (n=${c.length})` : "n/a";
    }),
    row("find_handoff calls", total("finds")),
    row("  that found something", total("findHits")),
    row("limit stops", total("stops")),
    "",
    "These are different tasks, not a controlled comparison. Read it as an indication only.",
  ].join("\n");
}
