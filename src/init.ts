import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { agentFiles, DRAFT, FIND, LIST, SAVE, SERVER } from "./agents.js";
import { ensureStateDir } from "./store.js";
import { DEFAULTS } from "./limits.js";

const GATE = "handoff-gate.mjs";
const LIMITS = "handoff-limits.mjs";
const GATE_MATCHER = "^(Bash|PowerShell|Monitor|ExitPlanMode|Agent|Edit|Write|NotebookEdit)$|^mcp__.*([Dd]elete|[Rr]emove|[Dd]rop|[Tt]rash|[Pp]ush|[Mm]igrat|[Ss]ql|[Qq]uery|[Ee]xecute|run_implementation)";
const LOG_MATCHER = "Edit|Write|NotebookEdit";

function handler(script: string, mode: string, block = false) {
  return {
    type: "command", command: "node", args: [`\${CLAUDE_PROJECT_DIR}/.claude/hooks/${script}`, mode],
    timeout: 10, ...(block ? { onFailure: "block" } : {}),
  };
}

// event, matcher, handler
const HOOKS = [
  ["PreToolUse", GATE_MATCHER, handler(GATE, "pre", true)],
  ["PreToolUse", "*", handler(LIMITS, "check")],
  ["PostToolUse", LOG_MATCHER, handler(GATE, "post")],
  ["PostToolUse", "*", handler(LIMITS, "ok")],
  ["PostToolUseFailure", "*", handler(LIMITS, "fail")],
  ["PostToolBatch", "*", handler(LIMITS, "batch")],
  ["SubagentStop", "*", handler(LIMITS, "agentstop")],
  ["SessionStart", "*", handler(LIMITS, "lead")],
  // Skills' injected commands skip PreToolUse. Here "ask" blocks the command.
  ["PreSkillShellCommand", "Bash|PowerShell", handler(GATE, "pre", true)],
] as const;

export const version = (): string =>
  JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8")).version;

export const isOurServer = (s: any): boolean =>
  (s?.args ?? []).some((a: string) => /(^|[\\/])relay-handoff(@[\w.-]+|-[\d.]+\.tgz)?$|\/dist\/cli\.js$/.test(a));

/** Files `init` creates go in .git/info/exclude: local only, never committed for teammates. */
function exclude(root: string, mcpWasThere: boolean): string[] {
  const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  let file: string;
  try { file = path.resolve(root, git("rev-parse", "--git-path", "info/exclude")); } catch { return []; }
  const notes: string[] = [];
  try {
    git("ls-files", "--error-unmatch", ".mcp.json");
    notes.push("warning: .mcp.json is tracked by git, so teammates would get the handoff entry if you commit it");
  } catch {}
  const have = existsSync(file) ? readFileSync(file, "utf8") : "";
  const want = [".claude/settings.local.json", ".claude/hooks/handoff-*.mjs", ".claude/agents/handoff-*.md", ...(mcpWasThere ? [] : [".mcp.json"])]
    .filter((l) => !have.split(/\r?\n/).includes(l));
  if (want.length) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, have + (have && !have.endsWith("\n") ? "\n" : "") + want.join("\n") + "\n");
  }
  return notes;
}

/** Install the gate hooks into a project. Safe to run again; other settings are kept. */
export function init(root: string): string[] {
  const dir = path.join(root, ".claude");
  const file = path.join(dir, "settings.local.json");
  // Parse first: invalid JSON must abort before anything is written.
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const mcpFile = path.join(root, ".mcp.json");
  const mcpWasThere = existsSync(mcpFile);
  const mcp = existsSync(mcpFile) ? JSON.parse(readFileSync(mcpFile, "utf8")) : {};

  mkdirSync(path.join(dir, "hooks"), { recursive: true });
  const dist = path.dirname(fileURLToPath(import.meta.url));
  copyFileSync(path.join(dist, "gate.js"), path.join(dir, "hooks", GATE));
  copyFileSync(path.join(dist, "limits.js"), path.join(dir, "hooks", LIMITS));

  const config = path.join(root, ".handoff", "config.json");
  ensureStateDir(path.dirname(config));
  if (!existsSync(config)) writeFileSync(config, JSON.stringify(DEFAULTS, null, 2) + "\n"); // never overwrite

  // Reads need no rule: Claude Code already runs them without a prompt inside the project.
  // The handoff tools only touch .handoff/, so agents may call them without asking.
  const allow: string[] = ((settings.permissions ??= {}).allow ??= []);
  for (const t of [FIND, SAVE, LIST, DRAFT]) if (!allow.includes(t)) allow.push(t);
  const enabled: string[] = (settings.enabledMcpjsonServers ??= []);
  if (!enabled.includes(SERVER)) enabled.push(SERVER);

  const servers = (mcp.mcpServers ??= {});
  // Pinned, so the server matches the hook scripts copied above. (RELAY_HANDOFF_SPEC: test an unpublished build.)
  const spec = process.env.RELAY_HANDOFF_SPEC || `relay-handoff@${version()}`;
  // Replace only our own entry; leave anyone else's "handoff" alone.
  if (!servers[SERVER] || isOurServer(servers[SERVER])) {
    servers[SERVER] = { command: "npx", args: ["-y", spec, "serve"] };
  }
  writeFileSync(mcpFile, JSON.stringify(mcp, null, 2) + "\n");

  mkdirSync(path.join(dir, "agents"), { recursive: true });
  for (const a of agentFiles()) {
    const target = path.join(dir, "agents", a.file);
    if (!existsSync(target)) writeFileSync(target, a.text); // never overwrite edited agents
  }
  settings.hooks ??= {};
  const ours = (h: any) => [GATE, LIMITS].some((n) => JSON.stringify(h).includes(n));
  for (const event of new Set(HOOKS.map((h) => h[0]))) {
    const groups = (settings.hooks[event] ?? []).flatMap((g: any) => {
      const rest = (g.hooks ?? []).filter((h: any) => !ours(h));
      return rest.length ? [{ ...g, hooks: rest }] : [];
    });
    const added = HOOKS.filter((h) => h[0] === event).map(([, matcher, h]) => ({ matcher, hooks: [h] }));
    settings.hooks[event] = [...groups, ...added];
  }
  writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
  return [file, path.join(dir, "hooks", GATE), path.join(dir, "hooks", LIMITS), config, mcpFile, path.join(dir, "agents"), ...exclude(root, mcpWasThere)];
}
