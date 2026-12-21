import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { lastResult, measure, transcriptFiles } from "./metrics.mjs";
import { decide } from "./approve.mjs";
import { forceAgents, summarize } from "./run.mjs";
import { LEAD } from "../dist/limits.js";
import { render } from "./report.mjs";

test("tokens are summed once per message id across main and subagents", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bench-t-"));
  mkdirSync(path.join(dir, "p", "s1", "subagents"), { recursive: true });
  const msg = (id, n, content = []) => JSON.stringify({ type: "assistant", message: { id, content, usage: { input_tokens: n, output_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 100 } } });
  const read = (id, file_path) => [{ type: "tool_use", id, name: "Read", input: { file_path } }];
  writeFileSync(path.join(dir, "p", "s1.jsonl"), [msg("a", 10, read("t1", "x.js")), msg("a", 10, [{ type: "tool_use", id: "t2", name: "Agent", input: {} }]), "junk"].join("\n"));
  writeFileSync(path.join(dir, "p", "s1", "subagents", "agent-1.jsonl"), msg("b", 20, [...read("t3", "x.js"), ...read("t4", "y.js"), { type: "tool_use", id: "t5", name: "Grep", input: {} }]));
  assert.deepEqual(measure(transcriptFiles(dir, "s1")), { fresh: 36, cacheRead: 200, total: 236, filesRead: 2, searches: 1, agents: 1 });
});

test("cost comes from the last result event", () => {
  const stream = [{ type: "system", subtype: "init", session_id: "s1" }, { type: "result", total_cost_usd: 0.01 },
    { type: "result", total_cost_usd: 0.03, modelUsage: { m: { inputTokens: 1, outputTokens: 2, cacheCreationInputTokens: 3, cacheReadInputTokens: 4 } } }].map((e) => JSON.stringify(e)).join("\n");
  const r = lastResult(stream);
  assert.deepEqual([r.sessionId, r.cost, r.reported, r.error], ["s1", 0.03, 10, null]);
});

test("the unattended approver only accepts plans", () => {
  assert.ok(decide("Agent", { subagent_type: "handoff-implementation" }) && decide("ExitPlanMode", {}));
  for (const [tool, input] of [["Bash", { command: "git push" }], ["Write", { file_path: ".claude/settings.json" }], ["Agent", { subagent_type: "general-purpose" }]]) assert.ok(!decide(tool, input), tool);
});

test("report shows pass rate, mean and range per arm", () => {
  const row = (arm, fresh, pass) => ({ task: "bug", session: 1, arm, pass, fresh, cacheRead: 0, filesRead: 1, agents: 0, cost: 0.01, approvals: 0, stops: 0 });
  const text = summarize([row("without", 100, true), row("without", 300, false), row("with", 500, true)]);
  assert.match(text, /\| bug \| 1 \| without \| 1\/2 \| 200 \(100-300\)/);
  assert.match(text, /with: 1\/1 passed, 500 fresh tokens/);
});

test("forced mode replaces the small-task rule in the real lead text", () => {
  const forced = forceAgents(LEAD);
  assert.ok(!/No subagents/.test(forced));
  assert.match(forced, /Delegate every task/);
});

test("report totals only compare runs present in every arm", () => {
  const row = (arm, rep, fresh) => ({ task: "bug", session: 1, arm, rep, pass: true, fresh, cacheRead: 0, total: fresh, filesRead: 1, agents: 0, cost: 0.1, seconds: 1, approvals: 0, stops: 0 });
  const text = render({ model: "m", agents: "research=m", rows: [row("without", 1, 100), row("with", 1, 150), row("forced", 1, 900), row("without", 2, 7000)] });
  assert.match(text, /\| Fresh tokens[^|]*\| 100 \| 150 \(\+50%\) \| 900 \(\+800%\) \|/);
});
