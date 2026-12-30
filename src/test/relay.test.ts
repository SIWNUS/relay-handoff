import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { childEnv, parseOutput, runArgs } from "../apps.js";
import { gateReason } from "../gate.js";
import { launch } from "../connect.js";
import { startSession } from "../limits.js";
import { loadRelay, parseReport, Relay, setRelay } from "../relay.js";
import { Store } from "../store.js";

const ALL = ["research=codex/gpt-a", "planning=claude/opus", "implementation=codex/gpt-a", "testing=claude/sonnet", "review=claude/opus", "codex=plan", "claude=plan"];
const list = (app: string) => (app === "codex" ? ["gpt-a"] : ["opus", "sonnet"]);
const project = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "relay test "));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(path.join(dir, "a.js"), "old\n");
  return dir;
};

// One stand-in program for both apps. It logs what it was given and answers in that app's own format.
const fake = path.join(mkdtempSync(path.join(tmpdir(), "relay fake ")), "fake.mjs");
writeFileSync(fake, `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2), prompt = readFileSync(0, "utf8");
const app = args[0] === "exec" ? "codex" : "claude";
const role = /You are the (\\w+) worker/.exec(prompt)[1];
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ app, role, args, prompt, key: process.env.CODEX_API_KEY ?? process.env.OPENAI_API_KEY ?? null, claudeKey: process.env.ANTHROPIC_API_KEY ?? null, home: process.env.CLAUDE_CONFIG_DIR ?? null, token: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null }) + "\\n");
if (prompt.includes("HANG")) await new Promise((r) => setTimeout(r, 60000));
if (prompt.includes("SLOW")) await new Promise((r) => setTimeout(r, 400));
if (role === "implementation") writeFileSync("a.js", "new\\n");
const answer = { summary: role + " done", findings: role === "research" ? [{ topic: "cause", text: "a.js is old" }] : [], plan: role === "planning" ? "change a.js" : "", files: ["a.js", "../outside"], open: "none" };
const text = "Here:\\n\`\`\`json\\n" + JSON.stringify(answer) + "\\n\`\`\`";
if (prompt.includes("LIMIT")) { console.log(JSON.stringify(app === "codex" ? { type: "turn.failed", error: { message: "usage limit" } } : { is_error: true, result: "usage limit" })); process.exit(1); }
if (app === "codex") for (const e of [{ type: "item.completed", item: { type: "agent_message", text } }, { type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 5 } }]) console.log(JSON.stringify(e));
else console.log(JSON.stringify({ type: "result", is_error: false, result: text, usage: { input_tokens: 1, output_tokens: 2 }, permission_denials: [{ tool_name: "Bash", tool_input: { command: "rm x" } }] }));
`);
process.env.RELAY_CODEX_BIN = process.env.RELAY_CLAUDE_BIN = fake;
process.env.FAKE_LOG = path.join(path.dirname(fake), "log.jsonl");
const calls = () => readFileSync(process.env.FAKE_LOG!, "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("a task passes between codex and claude in both directions", async () => {
  const dir = project(), store = new Store(dir), relay = new Relay(store);
  setRelay(dir, ["on", ...ALL], list);
  process.env.OPENAI_API_KEY = "secret";
  try {
    const go = async (role: Parameters<Relay["run"]>[0]) => relay.wait(relay.run(role, "Update a", "do it").id);
    assert.match(await go("research"), /research on codex\/gpt-a finished.*11 fresh tokens[\s\S]*finding cause: a\.js is old/);
    assert.match(await go("planning"), /planning on claude\/opus finished[\s\S]*plan: change a\.js[\s\S]*refused by permissions: rm x/);
    assert.match(await go("implementation"), /files changed \(from git\): a\.js$/);
    await go("review");
  } finally { delete process.env.OPENAI_API_KEY; }
  const [, planning, implementation, review] = calls();
  assert.equal(planning.app, "claude");
  assert.match(planning.prompt, /a\.js is old/, "claude sees what codex found");
  assert.equal(implementation.app, "codex");
  assert.match(implementation.prompt, /change a\.js/, "codex sees claude's plan");
  assert.match(review.prompt, /Diff to review/);
  assert.equal(planning.key, null, "API keys are not passed on");
  const all = store.load();
  assert.equal(all.length, 1);
  assert.deepEqual(all[0].changes.map((c) => c.file), ["a.js"]);
  assert.ok(!Object.keys(all[0].file_hashes).some((f) => f.startsWith("..")));
});

test("off, no choice, inside a worker, and two writers are refused", async () => {
  const dir = project(), relay = new Relay(new Store(dir));
  assert.throws(() => relay.run("research", "t", "i"), /orchestration is off/);
  assert.throws(() => setRelay(dir, ["on", ALL[0]], list), /every role first[\s\S]*planning=/);
  assert.equal(existsSync(path.join(dir, ".handoff", "relay.json")), false, "nothing written");
  setRelay(dir, ["on", ...ALL], list);
  process.env.RELAY_WORKER = "1";
  try { assert.throws(() => relay.run("research", "t", "i"), /can't start other workers/); } finally { delete process.env.RELAY_WORKER; }
  const job = relay.run("implementation", "t", "SLOW");
  assert.throws(() => relay.run("testing", "t", "i"), /still running/);
  assert.match(await relay.wait(job.id, 20), /still running[\s\S]*check_role/);
  assert.match(await relay.wait(job.id), /finished/);
  setRelay(dir, ["off"], list);
  assert.throws(() => relay.run("research", "t", "i"), /orchestration is off/);
});

test("a failed run says why and saves nothing; stopping ends the worker", async () => {
  const dir = project(), store = new Store(dir), relay = new Relay(store);
  setRelay(dir, ["on", ...ALL], list);
  for (const role of ["research", "planning"] as const) {
    assert.match(await relay.wait(relay.run(role, "t", "LIMIT").id), /FAILED after \d+s: usage limit/);
  }
  assert.equal(store.load().length, 0);
  const job = relay.run("research", "t", "HANG");
  relay.stopAll();
  assert.match(await relay.wait(job.id, 5000), /FAILED/);
});

test("settings are checked before they are written", () => {
  const dir = project();
  for (const [word, why] of [["review=codex/nope", /no model "nope"/], ["cook=codex/gpt-a", /unknown role/], ["review=cursor/x", /unknown app/], ["review=claude/a b;c", /invalid model/], ["maybe", /is not on, off/]] as const) {
    assert.throws(() => setRelay(dir, [word], list), why);
  }
  assert.equal(setRelay(dir, ["review=claude/claude-opus-5-6"], list).roles.review?.model, "claude-opus-5-6");
  assert.equal(loadRelay(dir).orchestration, false);
});

test("read-only roles get no way to write; prompts never go on the command line", () => {
  const o = { root: "/p", model: "m", testCommands: ["npm test"], settingsFile: "s" };
  assert.ok(runArgs("codex", { ...o, access: "read" }).includes("read-only"));
  assert.ok(runArgs("codex", { ...o, access: "edit" }).includes("workspace-write"));
  const tools = (access: "read" | "edit" | "test") => { const a = runArgs("claude", { ...o, access }); return a[a.indexOf("--tools") + 1]; };
  assert.equal(tools("read"), "Read,Grep,Glob");
  assert.equal(tools("test"), "Read,Grep,Glob,Bash");
  assert.match(tools("edit"), /Edit,Write/);
  assert.equal(childEnv("claude", "plan", { ANTHROPIC_API_KEY: "x", PATH: "p" }).ANTHROPIC_API_KEY, undefined);
});

test("API key: chosen explicitly, own key only, never saved, no silent fallback", async () => {
  const dir = project(), relay = new Relay(new Store(dir));
  assert.throws(() => setRelay(dir, ["on", ...ALL.slice(0, 5)], list), /how each app is paid for[\s\S]*codex=plan or codex=key/);
  setRelay(dir, ["on", ...ALL, "codex=key", "claude=key"], list);
  const saved = [process.env.ANTHROPIC_API_KEY, process.env.OPENAI_API_KEY];
  delete process.env.ANTHROPIC_API_KEY; delete process.env.OPENAI_API_KEY;
  try {
    assert.throws(() => relay.run("research", "t", "i"), /CODEX_API_KEY or OPENAI_API_KEY is not set/);
    process.env.OPENAI_API_KEY = "sk-open"; process.env.ANTHROPIC_API_KEY = "sk-anth"; process.env.CLAUDE_CODE_OAUTH_TOKEN = "login";
    for (const role of ["research", "planning"] as const) await relay.wait(relay.run(role, "t", "i").id);
  } finally {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    for (const [i, k] of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"].entries()) { delete process.env[k]; if (saved[i]) process.env[k] = saved[i]; }
  }
  const [codex, claude] = calls().slice(-2);
  assert.deepEqual([codex.key, codex.claudeKey], ["sk-open", null]);
  assert.deepEqual([claude.key, claude.claudeKey], [null, "sk-anth"]);
  assert.match(claude.home, /claude-key-home$/, "no saved login to fall back to");
  assert.equal(claude.token, null);
  assert.doesNotMatch(readFileSync(path.join(dir, ".handoff", "relay.json"), "utf8"), /sk-/);
});

test("a parent session's sign-in is dropped for key runs only", () => {
  const env = { ANTHROPIC_API_KEY: "k", CLAUDE_CODE_OAUTH_TOKEN: "t", CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1", CLAUDE_CODE_GIT_BASH_PATH: "b", PATH: "p" };
  assert.deepEqual(childEnv("claude", "key", env, "h"), { ANTHROPIC_API_KEY: "k", CLAUDE_CODE_GIT_BASH_PATH: "b", PATH: "p", RELAY_WORKER: "1", CLAUDE_CONFIG_DIR: "h" });
  assert.equal(childEnv("claude", "plan", env).CLAUDE_CODE_OAUTH_TOKEN, "t");
});

test("messy worker output", () => {
  assert.equal(parseReport("/p", "research", "no json here"), null);
  const r = parseReport("/p", "review", 'x {"summary":"s","findings":[{"topic":"bug","text":"t"},{"topic":1}],"changes":[{"file":"a"}],"tests":[{"name":"n","result":"maybe"}],"plan":"p"} y')!;
  assert.deepEqual(r.save, { findings: [{ topic: "review: bug", text: "t" }], tests: [], files: [], plan: undefined, changes: [] });
  assert.equal(parseOutput("codex", "garbage\n").ok, false);
  assert.equal(parseOutput("claude", "").ok, false);
});

test("gates and lead rules know about relay", () => {
  assert.match(gateReason("mcp__handoff__run_implementation")!, /plan acceptance/);
  assert.equal(gateReason("mcp__handoff__run_role", { role: "research" }), null);
  assert.ok(gateReason("Bash", { command: "npx relay-handoff relay off" }));
  assert.ok(gateReason("Bash", { command: "npx relay-handoff connect codex" }));
  assert.equal(gateReason("Bash", { command: "npx relay-handoff relay" }), null);
  assert.ok(gateReason("Edit", { file_path: "/p/.handoff/relay.json" }));
  const dir = project();
  assert.match(startSession("{}", dir), /team lead/);
  setRelay(dir, ["on", ...ALL], list);
  assert.equal(startSession("{}", dir), "");
  assert.deepEqual(launch(path.join("/x", "node_modules", "relay-handoff", "dist")).slice(0, 2), ["npx", "-y"]);
});
