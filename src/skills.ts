// Skill drafts are staged in .handoff/skills/. Claude Code loads anything under .claude/skills/,
// so only `install` (run by the user) moves a draft there.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { ensureStateDir, projectRoot } from "./store.js";

export interface Draft { name: string; description: string; when_to_use?: string; body: string }

const NAME = /^[a-z0-9][a-z0-9-]{1,63}$/;
// Built-in commands (code.claude.com/docs/en/commands): a project skill would replace them.
const RESERVED = new Set(("access add-dir advisor agents artifact-capabilities artifact-diagramming artifacts auto-mode-setup autocompact autofix-pr " +
  "background batch branch btw buddy bug cd changelog chrome claude-api claude-approvals claude-in-chrome clear code-review color compact config " +
  "context copy cost dataviz debug deep-research design design-sync desktop diff doctor effort eval-builder exit export fast feedback " +
  "fewer-permission-prompts focus fork goal heapdump help hooks ide import init insights install-github-app install-slack-app keybindings " +
  "list-agents login logout loop mcp memory mobile model motion notifications output-style passes permissions plan plugin plugin-authoring " +
  "powerup pr-comments privacy-settings project radio rate-limit-options recap reload-plugins reload-skills remote-control remote-env rename " +
  "restart resume review rewind run run-skill-generator sandbox schedule scroll-speed security-review setup-bedrock setup-vertex ship " +
  "ship-local simplify skill-doctor skills slides stats status statusline steward stickers stop subtask synced tags tasks team-onboarding " +
  "teleport terminal-setup theme tui ultraplan ultrareview update-config upgrade usage usage-credits verify vim voice web-setup whiteboard " +
  "workflow-authoring workflows").split(" "));
const KEYS = ["name", "description", "when_to_use"];
const MAX_LISTED = 1536, MAX_BODY = 8000;

export function render(d: Draft): string {
  // JSON strings are valid YAML, so colons and quotes can't break the frontmatter.
  const head = KEYS.filter((k) => d[k as keyof Draft]).map((k) => `${k}: ${JSON.stringify(d[k as keyof Draft])}`);
  return `---\n${head.join("\n")}\n---\n\n${d.body.trim()}\n`;
}

/** Strict on purpose: only the keys above, so a skill can't grant tools or add hooks. */
export function parse(text: string): Draft {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replace(/\r\n/g, "\n"));
  if (!m) throw new Error("draft has no frontmatter");
  const d: Record<string, string> = { body: m[2] };
  for (const line of m[1].split("\n")) {
    const kv = /^([\w-]+): (".*")$/.exec(line);
    if (!kv || !KEYS.includes(kv[1])) throw new Error(`frontmatter line not allowed: ${line.slice(0, 60)} (only ${KEYS.join(", ")}, quoted)`);
    d[kv[1]] = JSON.parse(kv[2]);
  }
  return d as unknown as Draft;
}

/** The description, whether written inline, quoted, or as a YAML block (`>-`, `|`). */
function describe(text: string): string {
  const lines = text.split(/\r?\n/);
  const i = lines.findIndex((l) => l.startsWith("description:"));
  if (i < 0) return "";
  let value = lines[i].slice("description:".length).trim();
  if (/^[>|][+-]?$/.test(value)) value = "";
  for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j++) value += " " + lines[j].trim();
  value = value.trim();
  try { if (value.startsWith('"')) return JSON.parse(value); } catch {}
  return value.replace(/^['"]|['"]$/g, "");
}

export class Skills {
  constructor(readonly root = projectRoot(), readonly home = homedir()) {}

  private staged(name: string) { return path.join(this.root, ".handoff", "skills", name, "SKILL.md"); }
  private installed(name: string) { return path.join(this.root, ".claude", "skills", name, "SKILL.md"); }

  private taken(name: string): boolean {
    return [this.root, this.home].some((base) =>
      existsSync(path.join(base, ".claude", "skills", name)) || existsSync(path.join(base, ".claude", "commands", `${name}.md`)));
  }

  check(d: Draft): void {
    if (!NAME.test(d.name ?? "") || d.name.startsWith("anthropic-skills")) throw new Error("name must be lowercase letters, digits and hyphens");
    if (RESERVED.has(d.name)) throw new Error(`"${d.name}" is a built-in or reserved name`);
    if (this.taken(d.name)) throw new Error(`a skill or command named "${d.name}" already exists`);
    if (!d.description?.trim() || !d.body?.trim()) throw new Error("description and body are required");
    if (d.description.length + (d.when_to_use?.length ?? 0) > MAX_LISTED) throw new Error(`description + when_to_use over ${MAX_LISTED} characters`);
    if (d.body.length > MAX_BODY) throw new Error(`body over ${MAX_BODY} characters`);
    if (/!`|```!/.test(d.body)) throw new Error("injected shell commands (!`...`) are not allowed in drafted skills");
  }

  draft(d: Draft): string {
    this.check(d);
    ensureStateDir(path.join(this.root, ".handoff"));
    const file = this.staged(d.name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, render(d));
    return file;
  }

  drafts(): string[] {
    const dir = path.join(this.root, ".handoff", "skills");
    return existsSync(dir) ? readdirSync(dir).filter((n) => existsSync(this.staged(n))) : [];
  }

  show(name: string): string {
    if (!this.drafts().includes(name)) throw new Error(`no draft named "${name}"`);
    return readFileSync(this.staged(name), "utf8");
  }

  install(name: string): string {
    const d = parse(this.show(name));
    if (d.name !== name) throw new Error(`draft name "${d.name}" doesn't match its folder "${name}"`);
    this.check(d); // again: the file may have been edited, and refuses to overwrite
    const file = this.installed(name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, render(d), { flag: "wx" });
    this.reject(name);
    return file;
  }

  reject(name: string): void {
    this.show(name);
    rmSync(path.dirname(this.staged(name)), { recursive: true, force: true });
  }

  /** One short line per skill, so the agent needn't read any SKILL.md. */
  list(max = 30): string {
    const lines: string[] = [];
    const add = (where: string, file: string, name: string) => {
      const desc = describe(readFileSync(file, "utf8"));
      lines.push(`${name} (${where}): ${desc.slice(0, 100)}`);
    };
    for (const [where, base] of [["project", this.root], ["personal", this.home]] as const) {
      const dir = path.join(base, ".claude", "skills");
      if (!existsSync(dir)) continue;
      for (const n of readdirSync(dir)) if (existsSync(path.join(dir, n, "SKILL.md"))) add(where, path.join(dir, n, "SKILL.md"), n);
    }
    for (const n of this.drafts()) add("draft, not installed", this.staged(n), n);
    if (lines.length > max) lines.splice(max, Infinity, `…and ${lines.length - max} more`);
    return lines.join("\n") || "no project or personal skills";
  }
}
