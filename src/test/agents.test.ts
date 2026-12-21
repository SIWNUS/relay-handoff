import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { init } from "../init.js";
import { resolveTask } from "../limits.js";

const project = mkdtempSync(path.join(tmpdir(), "handoff agents "));
writeFileSync(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: { other: { command: "x" } } }));
init(project);
const agents = path.join(project, ".claude", "agents");
const script = path.join(project, ".claude", "hooks", "handoff-limits.mjs");
const read = (...p: string[]) => readFileSync(path.join(project, ...p), "utf8");

test("six agents, review is read-only, MCP names match the registered server", () => {
  const files = readdirSync(agents).sort();
  assert.deepEqual(files, ["implementation", "planning", "research", "review", "skills", "testing"].map((n) => `handoff-${n}.md`));
  const server = Object.keys(JSON.parse(read(".mcp.json")).mcpServers);
  assert.deepEqual(server, ["other", "handoff"]);
  for (const f of files) {
    const text = read(".claude", "agents", f);
    assert.match(text, /^---\nname: handoff-\w+\ndescription: .+\ntools: /);
    const tools = /^tools: (.+)$/m.exec(text)![1].split(", ");
    assert.ok(tools.includes("mcp__handoff__find_handoff"), f);
    console.log(`${f}: ${tools.join(", ")}`);
  }
  assert.match(read(".claude", "agents", "handoff-review.md"), /^tools: Read, Grep, Glob, mcp__handoff__find_handoff$/m);
});

test("the skills agent can't write files or run commands", () => {
  const tools = /^tools: (.+)$/m.exec(read(".claude", "agents", "handoff-skills.md"))![1].split(", ");
  assert.deepEqual(tools.filter((t) => /^(Edit|Write|NotebookEdit|Bash|PowerShell)$/.test(t)), []);
  assert.match(read(".claude", "agents", "handoff-research.md"), /skill gap:/);
});

test("init twice changes nothing and keeps edited agents", () => {
  const edited = path.join(agents, "handoff-research.md");
  writeFileSync(edited, "mine");
  const before = [read(".mcp.json"), read(".claude", "settings.local.json")];
  init(project);
  assert.deepEqual([read(".mcp.json"), read(".claude", "settings.local.json")], before);
  assert.equal(readFileSync(edited, "utf8"), "mine");
});

test("SessionStart prints the team-lead rules", () => {
  const r = spawnSync(process.execPath, [script, "lead"], { input: "{}", encoding: "utf8" });
  assert.equal(r.status, 0);
  console.log(r.stdout);
  assert.match(r.stdout, /find_handoff/);
  assert.ok(r.stdout.length < 1200, `${r.stdout.length} chars`);
});

test("an agent-finished turn continues the task; a typed prompt starts a new one", () => {
  const t = path.join(project, "n.jsonl");
  const add = (o: object) => appendFileSync(t, JSON.stringify(o) + "\n");
  const dir = path.join(project, ".handoff", "limits");
  add({ type: "user", promptId: "first" });
  assert.equal(resolveTask(dir, "n", "first", t), "first");
  add({ type: "user", promptId: "done", turnOrigin: "task_notification" });
  assert.equal(resolveTask(dir, "n", "done", t), "first");
  add({ type: "user", promptId: "next" });
  assert.equal(resolveTask(dir, "n", "next", t), "next");
});

test("subagent tokens count toward the budget; agents have separate streaks", () => {
  writeFileSync(path.join(project, ".handoff", "config.json"), JSON.stringify({ tokenBudget: 1000, noProgressCalls: 3 }));
  const transcript = path.join(project, "s.jsonl");
  const sub = path.join(project, "s", "subagents", "agent-x1.jsonl");
  mkdirSync(path.dirname(sub), { recursive: true });
  const reply = (f: string, id: string, n: number, timestamp: string) =>
    appendFileSync(f, JSON.stringify({ type: "assistant", timestamp, message: { id, usage: { input_tokens: n } } }) + "\n");
  appendFileSync(transcript, JSON.stringify({ type: "user", promptId: "p", timestamp: "2026-01-01T10:00:00Z" }) + "\n");
  reply(transcript, "m", 300, "2026-01-01T10:00:01Z");
  reply(sub, "old", 5000, "2026-01-01T09:00:00Z"); // earlier task, resumed agent
  reply(sub, "s1", 200, "2026-01-01T10:00:02Z");
  const run = (mode: string, extra: object) => {
    const r = spawnSync(process.execPath, [script, mode], {
      input: JSON.stringify({ session_id: "s", prompt_id: "p", transcript_path: transcript, tool_name: "Read", tool_input: { file_path: "a" }, ...extra }),
      encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: project },
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  // Three agents (main, x1, x2) reading the same file three times each: none is stuck.
  for (let i = 0; i < 3; i++) for (const agent_id of [undefined, "x1", "x2"]) assert.equal(run("check", { agent_id }), "");
  reply(sub, "s2", 600, "2026-01-01T10:00:03Z");
  run("agentstop", { agent_id: "x1", agent_transcript_path: sub });
  const out = run("check", { agent_id: undefined, tool_input: { file_path: "b" } });
  console.log(out);
  assert.match(out, /token budget reached \(about 1100 of 1000\)/);
});
