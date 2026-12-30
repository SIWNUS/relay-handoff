#!/usr/bin/env node
// Hook script. `init` copies the compiled file into the project, so it may only import Node built-ins.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

// A position where a shell starts a new command (also inside `bash -c "..."`, xargs, sudo, find -exec).
const AT = String.raw`(?:^|[;&|\n({\x60]|\bsudo\s|\bxargs(?:\s+-\S+)*\s|\s-exec\s|\s-c(?:ommand)?\s+["']|\s\/c\s+["']?)\s*(?:\w+=\S*\s+)*`;
const GIT = String.raw`git(?:\.exe)?(?:\s+-[cC]\s+(?:"[^"]*"|'[^']*'|\S+)|\s+--?[\w-]+(?:=\S+)?)*\s+`;
const at = (body: string, flags = "i") => new RegExp(AT + body, flags);

const SQL = /\b(?:drop\s+(?:table|database|schema|column|view|index)|truncate\s+(?:table\s+)?\w|delete\s+from|alter\s+table)\b/i;
const SQL_CLIENT = /\b(?:psql|mysql|mariadb|sqlite3|sqlcmd|mongosh|Invoke-Sqlcmd|clickhouse-client|wrangler\s+d1)\b/i;

const RULES: [string, RegExp][] = [
  ["git push", at(GIT + String.raw`push\b`)],
  ["deletion", at(String.raw`(?:rm|rmdir|rd|del|erase|ri|unlink|shred|rimraf|Remove-Item|Clear-Content)(?![\w.:-])`)],
  ["deletion", at(GIT + String.raw`(?:rm\b|clean\b|reset\s+[^;&|]*--hard|stash\s+(?:drop|clear)\b)`)],
  ["deletion", at(GIT + String.raw`[Bb]ranch\s+[^;&|]*(?:-[dD]\b|--delete)`, "")],
  ["deletion", /\bfind\b[^;&|]*\s-delete\b|(?:::|\.)Delete\(|\bnpx\s+(?:-y\s+)?rimraf\b/i],
  ["DB migration", /\b(?:prisma\s+(?:migrate\s+(?:deploy|dev|reset|resolve)|db\s+push)|drizzle-kit\s+(?:push|migrate|drop)|knex\s+migrate|sequelize(?:-cli)?\s+db:|typeorm\b[^;&|]*migration:(?:run|revert)|alembic\s+(?:upgrade|downgrade)|(?:rails|rake)\s+db:(?:migrate(?!:status)|rollback|drop|reset|schema:load)|manage\.py\s+(?:migrate|flush)|flyway\b[^;&|]*\s(?:migrate|clean|undo)|liquibase\b[^;&|]*\s(?:update|rollback|drop)|supabase\s+(?:db\s+(?:push|reset)|migration\s+up)|artisan\s+migrate(?!:status)|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?\S*migrat\S*)/i],
  ["DB migration", /\b(?:dotnet\s+ef\s+database\s+(?:update|drop)|dropdb)\b/i],
];

// Anything written under .claude/skills/ or .claude/commands/ (the older skill format) is live at once, so it needs the user's approval.
// These switch off the gates or limits, or override the user's model choices.
const SKILLS_DIR = /\.claude[\\/]+(?:skills|commands)\b/i;
const PROTECTED = String.raw`(?:\.claude[\\/]+(?:settings[\w.-]*\.json|hooks|agents)|\.handoff[\\/]+(?:config\.json|relay\.json|worker-settings\.json|claude-key-home|limits|edits\.jsonl)|\.mcp\.json)`;
const CONFIG = new RegExp(PROTECTED + String.raw`(?![\w-])`, "i");
const CONFIG_FILE = new RegExp(String.raw`(?:^|\/)` + PROTECTED + String.raw`(?:\/|$)`, "i");
// `init` and `models a=b` rewrite those files.
const CONFIG_CLI = /(?:relay-handoff(?:@[\w.-]+)?|cli\.js)["']?\s+(?:--root[= ](?:"[^"]*"|\S+)\s+)?(?:(?:init|off|on|uninstall|connect)\b|relay\s+[^\s;&|]|models\b[^;&|\n]*=)/i;
const SHELL_WRITE = [
  at(String.raw`(?:cp|mv|copy|move|ln|mkdir|md|tee|touch|xcopy|robocopy|curl|wget|tar|unzip|node|python3?|New-Item|ni|Copy-Item|cpi|Move-Item|mi|Set-Content|sc|Add-Content|Out-File|Rename-Item|git\s+clone|sed\s+-i)\b`),
  new RegExp(String.raw`>\s*["']?[^\s;&|]*(?:\.claude[\\/]+(?:skills|commands)|` + PROTECTED + ")", "i"),
];
const SKILL_INSTALL = /(?:relay-handoff(?:@[\w.-]+)?|cli\.js)[^;&|\n]*\bskills\b[^;&|\n]*\binstall\b|\bnpx\s+(?:-y\s+)?skills\s+add\b/i;

/** Why this tool call needs the user's approval, or null to let it run. */
export function gateReason(tool: string, input: Record<string, unknown> = {}): string | null {
  if (tool === "ExitPlanMode") return "plan acceptance";
  // The agent pipeline has its own plan step: starting implementation is accepting the plan.
  if (tool === "Agent") return input.subagent_type === "handoff-implementation" ? "plan acceptance (starting implementation)" : null;
  if (tool === "Edit" || tool === "Write" || tool === "NotebookEdit") {
    const file = String(input.file_path ?? input.notebook_path ?? "").replace(/\\/g, "/");
    if (/(?:^|\/)\.claude\/(?:skills|commands)\//i.test(file)) return "skill install";
    return CONFIG_FILE.test(file) ? "changing handoff or Claude Code configuration" : null;
  }
  if (tool === "Bash" || tool === "PowerShell" || tool === "Monitor") {
    const cmd = String(input.command ?? "").replace(/(?:\\|`)\r?\n/g, " ");
    const writes = SHELL_WRITE.some((re) => re.test(cmd));
    if (SKILL_INSTALL.test(cmd) || (writes && SKILLS_DIR.test(cmd))) return "skill install";
    if (CONFIG_CLI.test(cmd) || (writes && CONFIG.test(cmd))) return "changing handoff or Claude Code configuration";
    for (const [why, re] of RULES) if (re.test(cmd)) return why;
    if (SQL.test(cmd) && SQL_CLIENT.test(cmd)) return "DB migration (destructive SQL)";
    return null;
  }
  if (tool.startsWith("mcp__")) {
    const name = tool.split("__").slice(2).join("__");
    if (name === "run_implementation") return "plan acceptance (starting implementation)";
    if (/delete|remove|drop|trash/i.test(name)) return "deletion";
    if (/push/i.test(name)) return "push";
    if (/migrat/i.test(name)) return "DB migration";
    if (/sql|query|execute/i.test(name) && SQL.test(JSON.stringify(input))) return "DB migration (destructive SQL)";
  }
  return null;
}

export function editEntry(event: any, root: string, now = new Date().toISOString()) {
  const file = event.tool_input?.file_path ?? event.tool_input?.notebook_path;
  if (!file) return null;
  return {
    time: now, tool: event.tool_name, file: path.relative(root, path.resolve(root, file)).split(path.sep).join("/"),
    session: event.session_id, agent: event.agent_type ?? "main",
  };
}

export function runHook(mode: string, stdin: string): { code: number; stdout: string; stderr: string } {
  const out = { code: 0, stdout: "", stderr: "" };
  try {
    const event = JSON.parse(stdin);
    if (mode === "pre") {
      if (typeof event.tool_name !== "string") throw new Error("no tool_name");
      const why = gateReason(event.tool_name, event.tool_input);
      if (why) out.stdout = JSON.stringify({ hookSpecificOutput: {
        hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: `handoff gate: ${why} needs your approval`,
      } });
    } else if (mode === "post") {
      const root = process.env.CLAUDE_PROJECT_DIR || event.cwd || process.cwd();
      const entry = editEntry(event, root);
      if (entry) {
        mkdirSync(path.join(root, ".handoff"), { recursive: true });
        appendFileSync(path.join(root, ".handoff", "edits.jsonl"), JSON.stringify(entry) + "\n");
      }
    } else throw new Error(`unknown mode ${mode}`);
  } catch (e) {
    out.code = mode === "post" ? 1 : 2; // a broken gate blocks; a broken log only warns
    out.stderr = `handoff gate error: ${(e as Error).message}`;
  }
  return out;
}

if (process.argv[2] === "pre" || process.argv[2] === "post") {
  const r = runHook(process.argv[2], readFileSync(0, "utf8"));
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
