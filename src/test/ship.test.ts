import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gateReason } from "../gate.js";
import { init, version } from "../init.js";
import { collect, report } from "../stats.js";
import { uninstall } from "../uninstall.js";

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = () => mkdtempSync(path.join(tmpdir(), "handoff ship "));
const hook = (project: string, mode: string, input: object) => spawnSync(process.execPath, [path.join(project, ".claude", "hooks", "handoff-limits.mjs"), mode],
  { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: project } }).stdout;
const cli = (project: string, ...a: string[]) => spawnSync(process.execPath, [path.join(dist, "cli.js"), ...a, "--root", project], { encoding: "utf8" });

test("init launches the pinned package with npx and hides its files from git", () => {
  const dir = tmp();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  init(dir);
  init(dir);
  const server = JSON.parse(readFileSync(path.join(dir, ".mcp.json"), "utf8")).mcpServers.handoff;
  assert.deepEqual(server, { command: "npx", args: ["-y", `relay-handoff@${version()}`, "serve"] });
  const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: dir }).toString();
  assert.equal(status, "", "nothing init wrote shows up in git");
});

test("off: no lead rules, no limits, session recorded as off", () => {
  const dir = tmp();
  init(dir);
  assert.match(hook(dir, "lead", { session_id: "s-on" }), /team lead/);
  assert.equal(cli(dir, "off").status, 0);
  assert.equal(hook(dir, "lead", { session_id: "s-off" }), "");
  hook(dir, "lead", { session_id: "s-off" });
  writeFileSync(path.join(dir, ".handoff", "config.json"), JSON.stringify({ tokenBudget: 1, noProgressCalls: 1, enabled: false }));
  for (let i = 0; i < 3; i++) assert.equal(hook(dir, "check", { session_id: "s-off", prompt_id: "p", tool_name: "Read", tool_input: {} }), "");
  const log = readFileSync(path.join(dir, ".handoff", "sessions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(log.map((e) => [e.session, e.enabled]), [["s-on", true], ["s-off", false]]);
  cli(dir, "on");
  assert.match(hook(dir, "lead", { session_id: "s-on" }), /team lead/);
});

test("stats groups real sessions into on, off and before install", () => {
  const dir = tmp(), projects = tmp();
  mkdirSync(path.join(projects, "p"));
  const write = (id: string, fresh: number, cwd = dir) => {
    const file = path.join(projects, "p", `${id}.jsonl`);
    const add = (o: object) => appendFileSync(file, JSON.stringify(o) + "\n");
    add({ type: "user", cwd, message: { content: "hi" } });
    add({ type: "assistant", message: { id: `m${id}`, usage: { input_tokens: fresh, output_tokens: 0 }, content: [{ type: "tool_use", id: "t", name: "mcp__handoff__find_handoff", input: {} }] } });
    add({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "[1] x — FRESH" }] } });
    add({ type: "cost-state", totalCostUSD: fresh / 1000 });
  };
  write("before", 500);
  const until = Date.now() + 30;
  while (Date.now() < until); // the install must be later than the old transcript
  init(dir);
  write("a", 100); write("b", 300); write("c", 200); write("elsewhere", 9, tmp());
  for (const [session, enabled] of [["a", true], ["b", true], ["c", false]]) {
    appendFileSync(path.join(dir, ".handoff", "sessions.jsonl"), JSON.stringify({ session, enabled }) + "\n");
  }
  const sessions = collect(dir, projects);
  assert.deepEqual(sessions.map((s) => `${s.id}:${s.group}:${s.fresh}`).sort(), ["a:on:100", "b:on:300", "before:before install:500", "c:off:200"]);
  const text = report(sessions);
  console.log(text);
  assert.match(text, /fresh tokens\s+100 \/ 300\s+200 \/ 200\s+500 \/ 500/);
  assert.match(text, /not a controlled comparison/);
});

test("uninstall removes what init added and nothing else", () => {
  const dir = tmp();
  writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { other: { command: "x" } } }));
  mkdirSync(path.join(dir, ".claude"));
  writeFileSync(path.join(dir, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(ls)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "mine" }] }] } }));
  init(dir);
  const edited = path.join(dir, ".claude", "agents", "handoff-review.md");
  appendFileSync(edited, "my note\n");
  console.log(uninstall(dir).join("\n"));
  const s = JSON.parse(readFileSync(path.join(dir, ".claude", "settings.local.json"), "utf8"));
  assert.deepEqual(s, { permissions: { allow: ["Bash(ls)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "mine" }] }] }, enabledMcpjsonServers: [] });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(dir, ".mcp.json"), "utf8")).mcpServers), ["other"]);
  assert.ok(!existsSync(path.join(dir, ".claude", "hooks", "handoff-gate.mjs")));
  assert.ok(existsSync(edited) && !existsSync(path.join(dir, ".claude", "agents", "handoff-research.md")));
  assert.ok(existsSync(path.join(dir, ".handoff")));
  uninstall(dir, true);
  assert.ok(!existsSync(path.join(dir, ".handoff")));
});

test("demo shows what asks and what runs", () => {
  const r = spawnSync(process.execPath, [path.join(dist, "cli.js"), "demo"], { encoding: "utf8" });
  assert.match(r.stdout, /npm test\s+runs without asking/);
  assert.match(r.stdout, /git push\s+handoff gate/);
});

test("gate covers versioned and new commands", () => {
  for (const command of ["npx relay-handoff@0.1.0 init", "npx relay-handoff off", "npx -y relay-handoff@latest uninstall --purge",
    "npx relay-handoff@0.1.0 skills install x", "npx relay-handoff models research=opus"]) {
    assert.ok(gateReason("Bash", { command }), command);
  }
  for (const command of ["npx relay-handoff stats", "npx relay-handoff@0.1.0 models", "npx relay-handoff skills show x"]) {
    assert.equal(gateReason("Bash", { command }), null, command);
  }
});
