// Token and tool counts from Claude Code transcripts (main + subagents).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const entries = (file: string): any[] =>
  readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

export function sessionFiles(main: string): string[] {
  const sub = path.join(main.replace(/\.jsonl$/, ""), "subagents");
  return [main, ...(existsSync(sub) ? readdirSync(sub).filter((f) => f.endsWith(".jsonl")).map((f) => path.join(sub, f)) : [])];
}

export interface Measure {
  fresh: number; cacheRead: number; filesRead: number; agents: number;
  finds: number; findHits: number; cost: number | null;
}

export function measure(files: string[]): Measure {
  const usage = new Map<string, any>(), tools = new Map<string, any>(), results = new Map<string, string>();
  let cost: number | null = null;
  for (const file of files) for (const e of entries(file)) {
    if (e.type === "cost-state" && typeof e.totalCostUSD === "number" && file === files[0]) cost = e.totalCostUSD;
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === "user") for (const c of content) if (c.type === "tool_result") results.set(c.tool_use_id, JSON.stringify(c.content));
    if (e.type !== "assistant" || !e.message) continue;
    const u = e.message.usage;
    // One response spans several lines with the same id: keep one (the largest) per id.
    if (u && (!usage.has(e.message.id) || u.output_tokens > usage.get(e.message.id).output_tokens)) usage.set(e.message.id, u);
    for (const c of content) if (c.type === "tool_use") tools.set(c.id, c);
  }
  const sum = (k: string) => [...usage.values()].reduce((a, u) => a + (u[k] ?? 0), 0);
  const calls = [...tools.values()];
  const finds = calls.filter((c) => c.name === "mcp__handoff__find_handoff");
  return {
    fresh: sum("input_tokens") + sum("output_tokens") + sum("cache_creation_input_tokens"),
    cacheRead: sum("cache_read_input_tokens"),
    filesRead: new Set(calls.filter((c) => c.name === "Read").map((c) => path.resolve(String(c.input?.file_path)).toLowerCase())).size,
    agents: calls.filter((c) => c.name === "Agent").length,
    finds: finds.length,
    findHits: finds.filter((c) => /FRESH|STALE/.test(results.get(c.id) ?? "")).length,
    cost,
  };
}
