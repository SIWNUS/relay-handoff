import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { init } from "../init.js";
import { scanTokens, signature, total } from "../limits.js";

const project = mkdtempSync(path.join(tmpdir(), "handoff limits "));
init(project);
const script = path.join(project, ".claude", "hooks", "handoff-limits.mjs");
const transcript = path.join(project, "t.jsonl");
writeFileSync(transcript, "");

const line = (o: object) => appendFileSync(transcript, JSON.stringify(o) + "\n");
const user = (promptId: string) => line({ type: "user", promptId });
const reply = (id: string, n: number) => line({ type: "assistant", message: { id, usage: { input_tokens: n, output_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 999999 } } });

const run = (mode: string, prompt: string, tool: string, tool_input: object, extra: object = {}) => {
  const r = spawnSync(process.execPath, [script, mode], {
    input: JSON.stringify({ session_id: "s", prompt_id: prompt, tool_name: tool, tool_input, transcript_path: transcript, ...extra }),
    encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: project },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
};
const check = (p: string, tool: string, input: object) => run("check", p, tool, input);
const decision = (o: any) => o?.hookSpecificOutput?.permissionDecision;
const reason = (o: any) => o?.hookSpecificOutput?.permissionDecisionReason;

test("tokens: only this prompt, each message once, cache reads excluded, incremental", () => {
  const f = path.join(project, "tok.jsonl");
  const add = (o: object) => appendFileSync(f, JSON.stringify(o) + "\n");
  const a = (id: string, n: number) => add({ type: "assistant", message: { id, usage: { input_tokens: n, output_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 5000 } } });
  add({ type: "user", promptId: "old" }); a("m0", 100000);
  add({ type: "user", promptId: "new" }); a("m1", 100); a("m1", 100);
  add({ type: "user", promptId: "new" }); // tool result
  appendFileSync(f, '{"type":"assistant","message":{"id":"half"'); // still being written
  let state = scanTokens(f, "new");
  assert.equal(total(state), 103);
  appendFileSync(f, ',"usage":{"input_tokens":7}}}\n');
  state = scanTokens(f, "new", state);
  assert.equal(total(state), 110);
});

test("retries: 3 failures, then the 4th attempt is denied; interrupts don't count", () => {
  user("p1");
  const cmd = { command: "npm test" };
  run("fail", "p1", "Bash", cmd, { is_interrupt: true });
  for (let i = 0; i < 3; i++) {
    assert.equal(check("p1", "Bash", { ...cmd, description: `try ${i}` }), null, `attempt ${i + 1}`);
    run("fail", "p1", "Bash", { ...cmd, description: `try ${i}` });
  }
  const fourth = check("p1", "Bash", cmd);
  console.log(JSON.stringify(fourth));
  assert.equal(decision(fourth), "deny");
  assert.match(reason(fourth), /failed 3 times/);
  const after = check("p1", "Read", { file_path: "new.ts" });
  console.log(JSON.stringify(after));
  assert.equal(after.continue, false, "any later call ends the task");
  assert.equal(check("p2", "Bash", cmd), null, "a new prompt resets");
});

test("no progress: repeats trip it; new reads and edits reset it", () => {
  const read = { file_path: "a.ts" };
  for (let i = 0; i < 15; i++) assert.equal(check("p3", "Read", read), null);
  assert.equal(check("p3", "Read", { file_path: "b.ts" }), null, "something new resets");
  for (let i = 0; i < 10; i++) check("p3", "Read", read);
  run("ok", "p3", "Edit", { file_path: "a.ts" });
  for (let i = 0; i < 14; i++) assert.equal(check("p3", "Read", read), null, `repeat ${i} after edit`);
  const stop = check("p3", "Read", read);
  assert.equal(decision(stop), "deny");
  assert.match(reason(stop), /no progress in 15/);
  console.log(reason(stop));
});

test("rejected edits are counted from the batch hook and end the task", () => {
  const call = { tool_name: "Edit", tool_input: { file_path: "a", old_string: "zz", new_string: "x" }, tool_response: "<tool_use_error>String to replace not found</tool_use_error>" };
  let n = 0;
  const batch = () => run("batch", "p6", "", {}, { tool_name: undefined, tool_calls: [{ ...call, tool_use_id: `t${n++}` }] });
  assert.equal(batch(), null);
  assert.equal(batch(), null);
  const out = batch();
  console.log(JSON.stringify(out));
  assert.match(out.hookSpecificOutput.additionalContext, /failed 3 times.*Tell the user where you got stuck/);
  assert.equal(check("p6", "Read", { file_path: "z" }).continue, false);
});

test("batch hook skips calls the other hooks already counted", () => {
  const input = { file_path: "missing.txt" };
  for (const id of ["a", "b", "c"]) {
    run("check", "p7", "Read", input, { tool_use_id: id });
    run("fail", "p7", "Read", input, { tool_use_id: id });
    assert.equal(run("batch", "p7", "", {}, { tool_name: undefined, tool_calls: [{ tool_name: "Read", tool_input: input, tool_use_id: id, tool_response: "<tool_use_error>no such file</tool_use_error>" }] }), null);
  }
});

test("signatures keep nested fields and ignore key order", () => {
  const sig = (text: string) => signature("mcp__handoff__save_handoff", { task: "t", findings: [{ topic: "a", text }] });
  assert.notEqual(sig("one"), sig("two"));
  assert.equal(signature("X", { a: 1, b: { c: 1, d: 2 }, description: "x" }), signature("X", { b: { d: 2, c: 1 }, a: 1 }));
});

test("token budget from config.json", () => {
  writeFileSync(path.join(project, ".handoff", "config.json"), JSON.stringify({ tokenBudget: 500 }));
  user("p4"); reply("a", 200);
  assert.equal(check("p4", "Read", { file_path: "1" }), null);
  reply("b", 400);
  const out = check("p4", "Read", { file_path: "2" });
  console.log(reason(out));
  assert.match(reason(out), /token budget reached \(about 630 of 500\)/);
  user("p5");
  assert.equal(check("p5", "Read", { file_path: "1" }), null, "new task starts at zero");
});

test("fails open on bad input, and init keeps an edited config", () => {
  const r = spawnSync(process.execPath, [script, "check"], { input: "junk", encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  init(project);
  assert.equal(readFileSync(path.join(project, ".handoff", "config.json"), "utf8"), '{"tokenBudget":500}');
});
