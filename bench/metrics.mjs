// Numbers come from Claude Code's transcripts (main + subagents) and the stream-json result.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const lines = (file) => readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

export function transcriptFiles(projectsDir, sessionId) {
  for (const d of existsSync(projectsDir) ? readdirSync(projectsDir) : []) {
    const main = path.join(projectsDir, d, `${sessionId}.jsonl`);
    if (!existsSync(main)) continue;
    const sub = path.join(projectsDir, d, sessionId, "subagents");
    return [main, ...(existsSync(sub) ? readdirSync(sub).filter((f) => f.endsWith(".jsonl")).map((f) => path.join(sub, f)) : [])];
  }
  return [];
}

export function measure(files) {
  const usage = new Map(), tools = new Map();
  for (const file of files) for (const e of lines(file)) {
    if (e.type !== "assistant" || !e.message) continue;
    const u = e.message.usage;
    // One response spans several lines with the same id: keep one (the largest) per id.
    if (u && (!usage.has(e.message.id) || u.output_tokens > usage.get(e.message.id).output_tokens)) usage.set(e.message.id, u);
    for (const c of e.message.content ?? []) if (c.type === "tool_use") tools.set(c.id, c);
  }
  const sum = (k) => [...usage.values()].reduce((a, u) => a + (u[k] ?? 0), 0);
  const calls = [...tools.values()];
  const count = (name) => calls.filter((c) => c.name === name).length;
  const fresh = sum("input_tokens") + sum("output_tokens") + sum("cache_creation_input_tokens");
  return {
    fresh, cacheRead: sum("cache_read_input_tokens"), total: fresh + sum("cache_read_input_tokens"),
    filesRead: new Set(calls.filter((c) => c.name === "Read").map((c) => path.resolve(String(c.input?.file_path)).toLowerCase())).size,
    searches: count("Grep") + count("Glob"), agents: count("Agent"),
  };
}

/** A run can print several `result` events; the last one is cumulative. */
export function lastResult(stream) {
  const events = stream.split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const result = events.filter((e) => e.type === "result").at(-1);
  return {
    sessionId: events.find((e) => e.session_id)?.session_id,
    cost: result?.total_cost_usd ?? 0,
    // What Claude Code itself counted, across all models: a cross-check on the transcript sum.
    reported: Object.values(result?.modelUsage ?? {}).reduce((a, m) => a + m.inputTokens + m.outputTokens + m.cacheCreationInputTokens + m.cacheReadInputTokens, 0),
    error: result ? (result.is_error ? result.subtype : null) : "no result",
    init: events.find((e) => e.type === "system" && e.subtype === "init"),
  };
}
