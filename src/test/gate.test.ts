import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = () => mkdtempSync(path.join(tmpdir(), "handoff gate "));

// Run the script exactly as Claude Code would: `node <installed script> <mode>` with JSON on stdin.
const project = tmp();
const installed = spawnSync(process.execPath, [path.join(dist, "cli.js"), "init", "--root", project,
  ..."research planning implementation testing review skills".split(" ").map((n) => `${n}=inherit`)]);
const script = path.join(project, ".claude", "hooks", "handoff-gate.mjs");
const hook = (mode: string, input: unknown) => spawnSync(process.execPath, [script, mode], {
  input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8",
  env: { ...process.env, CLAUDE_PROJECT_DIR: project },
});
const pre = (tool_name: string, tool_input: object = {}) => hook("pre", { tool_name, tool_input });
const asks = (r: ReturnType<typeof pre>) => r.status === 0 && r.stdout.includes('"permissionDecision":"ask"');

test("init installed the script", () => {
  assert.equal(installed.status, 0, String(installed.stderr));
  assert.ok(existsSync(script));
});

const ASK = [
  "git push", "git -C x push origin main", 'git -C "my dir" push --force', "npm test && git push", "bash -c 'git push'",
  "rm -rf build", "sudo rm a", "find . -name x | xargs -0 rm", "find . -name '*.tmp' -delete", "del a.txt", "rd /s /q out",
  "cmd /c del a.txt", "Remove-Item -Recurse dist", "ri dist", "Get-ChildItem | ri", "[System.IO.File]::Delete('a')",
  "git clean -fd", "git branch -D old", "git reset --hard HEAD~1", "git rm a.txt",
  "npx prisma migrate deploy", "alembic upgrade head", "rails db:migrate", "python manage.py migrate", "npm run db:migrate",
  'psql -c "DROP TABLE users"', 'sqlite3 app.db "delete from users"',
];
const PASS = [
  "npm test", "git status", "git pull", "git stash push -m wip", "git branch -d-nothing".replace("-d-nothing", "--list"),
  "docker run --rm img", "ls -la", "npm run build", "grep -rn 'drop table' src", "git log --grep=push", "cat delete.ts",
  "npm rm left-pad", "rails db:migrate:status", "echo remove",
];

test("asks before push, deletion and migrations", () => {
  const missed = ASK.filter((c) => !asks(pre("Bash", { command: c })));
  assert.deepEqual(missed, []);
  assert.ok(asks(pre("PowerShell", { command: "Remove-Item x" })));
  assert.ok(asks(pre("Monitor", { command: "git push" })));
  assert.ok(asks(hook("pre", { hook_event_name: "PreSkillShellCommand", tool_name: "Bash", tool_input: { command: "git push" } })));
  console.log(`${ASK.length} risky commands asked. Sample: ${pre("Bash", { command: "git push" }).stdout}`);
});

test("safe commands pass with no output (no tokens)", () => {
  const caught = PASS.filter((c) => {
    const r = pre("Bash", { command: c });
    return r.status !== 0 || r.stdout !== "";
  });
  assert.deepEqual(caught, []);
  console.log(`${PASS.length} safe commands passed silently`);
});

test("plan acceptance and MCP tools", () => {
  assert.ok(asks(pre("ExitPlanMode", { plan: "x" })));
  assert.ok(asks(pre("Agent", { subagent_type: "handoff-implementation" })));
  assert.equal(pre("Agent", { subagent_type: "handoff-research" }).stdout, "");
  assert.ok(asks(pre("mcp__drive__trash_file")));
  assert.ok(asks(pre("mcp__github__push_files")));
  assert.ok(asks(pre("mcp__db__execute_sql", { sql: "DROP TABLE t" })));
  assert.equal(pre("mcp__db__execute_sql", { sql: "select 1" }).stdout, "");
  assert.equal(pre("mcp__handoff__find_handoff", { query: "delete from" }).stdout, "");
});

test("writing into .claude/skills needs approval", () => {
  for (const file_path of ["C:\\p\\.claude\\skills\\x\\SKILL.md", "/p/.claude/skills/x/SKILL.md", ".claude/skills/x/run.sh", ".claude/commands/x.md", "/home/u/.claude/commands/x.md"]) {
    assert.ok(asks(pre("Write", { file_path })), file_path);
    assert.ok(asks(pre("Edit", { file_path })), file_path);
  }
  assert.equal(pre("Write", { file_path: "/p/.handoff/skills/x/SKILL.md" }).stdout, "");
  assert.equal(pre("Edit", { file_path: "src/skills.ts" }).stdout, "");
  for (const command of ["cp -r .handoff/skills/x .claude/skills/x", "echo hi > .claude/skills/x/SKILL.md", "mkdir -p ~/.claude/skills/x",
    "relay-handoff skills install x", "cp a .claude/commands/", "echo x > .claude/commands/y.md", 'node "C:/a b/dist/cli.js" skills --root . install x', "npx -y skills add foo"]) {
    assert.ok(asks(pre("Bash", { command })), command);
  }
  assert.ok(asks(pre("PowerShell", { command: "Copy-Item x .claude\\skills\\x -Recurse" })));
  for (const command of ["ls .claude/skills", "cat .claude/skills/x/SKILL.md 2>/dev/null", "relay-handoff skills show x"]) {
    assert.equal(pre("Bash", { command }).stdout, "", command);
  }
});

test("changing settings or hooks needs approval", () => {
  for (const file_path of ["C:\\p\\.claude\\settings.json", "/p/.claude/settings.local.json", "/home/u/.claude/settings.json", ".claude/hooks/handoff-gate.mjs",
    ".claude/agents/handoff-research.md", ".handoff/config.json", "C:\\p\\.handoff\\limits\\s.jsonl", ".handoff/edits.jsonl", ".mcp.json"]) {
    assert.ok(asks(pre("Write", { file_path })), file_path);
    assert.ok(asks(pre("Edit", { file_path })), file_path);
  }
  for (const command of ["echo {} > .claude/settings.json", "sed -i s/ask/allow/ .claude/hooks/handoff-gate.mjs",
    "cp x.json .claude/settings.local.json", "mv .claude/hooks /tmp/h",
    "echo '{}' > .handoff/config.json", "echo x > .mcp.json", "cp a .claude/agents/x.md", "relay-handoff models research=opus",
    'node "C:/a b/dist/cli.js" init', "relay-handoff --root . init"]) assert.ok(asks(pre("Bash", { command })), command);
  assert.ok(asks(pre("PowerShell", { command: "Set-Content .claude\\settings.json '{}'" })));
  for (const command of ["cat .claude/settings.json", "ls .claude/hooks", "cat .handoff/config.json", "relay-handoff models", "npm init -y", "echo a > .handoff/skills/x/SKILL.md"]) assert.equal(pre("Bash", { command }).stdout, "", command);
  assert.equal(pre("Edit", { file_path: "src/settings.json" }).stdout, "");
  assert.equal(pre("Edit", { file_path: "src/config.json" }).stdout, "");
  assert.equal(pre("Write", { file_path: ".handoff/skills/x/SKILL.md" }).stdout, "");
  assert.equal(pre("Edit", { file_path: "src/hooks/useThing.ts" }).stdout, "");
});

test("broken input blocks the gate (exit 2)", () => {
  for (const bad of ["not json", "{}"]) {
    const r = hook("pre", bad);
    assert.equal(r.status, 2, bad);
    assert.match(r.stderr, /handoff gate error/);
  }
});

test("edits are logged silently", () => {
  const r = hook("post", { tool_name: "Edit", session_id: "s1", tool_input: { file_path: path.join(project, "src", "a.ts") } });
  assert.deepEqual([r.status, r.stdout], [0, ""]);
  const line = readFileSync(path.join(project, ".handoff", "edits.jsonl"), "utf8").trim();
  console.log(line);
  const e = JSON.parse(line);
  assert.deepEqual([e.tool, e.file, e.session, e.agent], ["Edit", "src/a.ts", "s1", "main"]);
});

test("init keeps existing settings and is safe to run twice", async () => {
  const { init } = await import("../init.js");
  const dir = tmp();
  const file = path.join(dir, ".claude", "settings.local.json");
  mkdirSync(path.dirname(file));
  const mine = { matcher: "Bash", hooks: [{ type: "command", command: "mine" }] };
  writeFileSync(file, JSON.stringify({ model: "x", permissions: { allow: ["Read", "Bash(ls)"], deny: ["WebFetch"] }, hooks: { PreToolUse: [mine] } }));
  init(dir);
  const first = readFileSync(file, "utf8");
  init(dir);
  assert.equal(readFileSync(file, "utf8"), first);
  const s = JSON.parse(first);
  assert.equal(s.model, "x");
  assert.deepEqual(s.permissions, { allow: ["Read", "Bash(ls)", "mcp__handoff__find_handoff", "mcp__handoff__save_handoff", "mcp__handoff__list_skills", "mcp__handoff__draft_skill"], deny: ["WebFetch"] });
  const registered = JSON.stringify(s.hooks);
  assert.match(registered, /Monitor/);
  assert.equal(s.hooks.PreSkillShellCommand[0].hooks[0].onFailure, "block");
  assert.equal(s.hooks.PreToolUse.length, 3);
  assert.deepEqual(s.hooks.PreToolUse[0], mine);

  writeFileSync(file, "{ broken");
  assert.throws(() => init(dir));
  assert.equal(readFileSync(file, "utf8"), "{ broken", "invalid settings are never overwritten");
  rmSync(dir, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});
