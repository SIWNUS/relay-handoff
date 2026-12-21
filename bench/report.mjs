// node bench/report.mjs [results.json] : writes BENCHMARK.md from the recorded runs.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tasks } from "./tasks.mjs";

const mean = (g, k) => g.reduce((a, r) => a + r[k], 0) / g.length;
const sum = (g, k) => g.reduce((a, r) => a + r[k], 0);
const num = (n) => Math.round(n).toLocaleString("en-US");
const usd = (n) => `$${n.toFixed(3)}`;
const change = (a, b) => (a ? `${b >= a ? "+" : "−"}${Math.abs(Math.round(((b - a) / a) * 100))}%` : "n/a");
const range = (g, k) => `${num(Math.min(...g.map((r) => r[k])))}–${num(Math.max(...g.map((r) => r[k])))}`;

const ARMS = { without: "without", with: "with handoff", forced: "handoff, agents forced" };

export function render({ model, agents, date, rows: all }, notes = "") {
  const arms = Object.keys(ARMS).filter((n) => all.some((r) => r.arm === n));
  const key = (r) => `${r.task} ${r.session} ${r.rep}`;
  // Totals are only fair over runs that every arm completed.
  const rows = all.filter((r) => arms.every((n) => all.some((o) => o.arm === n && key(o) === key(r))));
  const arm = (name, list = rows) => list.filter((r) => r.arm === name);
  const passed = (g) => `${g.filter((r) => r.pass).length}/${g.length}`;
  const total = (label, k, show = num, compare = true) => {
    const base = sum(arm("without"), k);
    return `| ${label} | ${arms.map((n) => show(sum(arm(n), k)) + (compare && n !== "without" ? ` (${change(base, sum(arm(n), k))})` : "")).join(" | ")} |`;
  };
  const cells = [...Map.groupBy(rows, (r) => `${r.task} ${r.session}`)];
  const label = (cell) => {
    const [id, s] = cell.split(" ");
    return tasks.find((t) => t.id === id).sessions.length > 1 ? `${id} (session ${s})` : id;
  };
  const chart = (title, k, digits = 0) => {
    const value = (g, n) => mean(arm(n, g), k).toFixed(digits);
    const top = Math.max(...cells.flatMap(([, g]) => arms.map((n) => Number(value(g, n)))));
    return arms.map((n) => ["```mermaid", "xychart-beta", `  title "${title}: ${ARMS[n]}"`,
      `  x-axis [${cells.map(([c]) => `"${label(c)}"`).join(", ")}]`, `  y-axis 0 --> ${digits ? (top * 1.1).toFixed(digits) : Math.ceil(top * 1.1)}`,
      `  bar [${cells.map(([, g]) => value(g, n)).join(", ")}]`, "```"].join("\n")).join("\n\n");
  };
  const errors = all.filter((r) => r.error);
  return `# handoff benchmark

${date ? `Run on ${date}. ` : ""}Claude Code 2.1.353, Windows 11. Lead model: **${model}**. Agent models: ${agents.split(",").join(", ")}.
${all.length} Claude Code sessions, up to ${Math.max(...rows.map((r) => r.rep))} runs per task and arm. **This is a small sample.**

${notes.trim()}

## Totals

Percentages compare with "without". Only runs that every arm completed are counted (${rows.length} of ${all.length}).

| | ${arms.map((n) => ARMS[n]).join(" | ")} |
|---|${arms.map(() => "---|").join("")}
| Passed | ${arms.map((n) => passed(arm(n))).join(" | ")} |
${total("Fresh tokens (input, output, cache writes)", "fresh")}
${total("Cache read tokens", "cacheRead")}
${total("All tokens", "total")}
${total("Cost (Claude Code estimate)", "cost", usd)}
${total("Files read (sum over sessions)", "filesRead")}
${total("Time, seconds", "seconds")}
${total("Agents started", "agents", num, false)}
${total("Plan approvals you would have clicked", "approvals", num, false)}
${total("Limit stops", "stops", num, false)}

## Per task (mean of runs, range in brackets)

| task | arm | passed | fresh tokens | all tokens | files read | agents | cost |
|---|---|---|---|---|---|---|---|
${cells.flatMap(([cell, g]) => arms.map((n) => {
    const x = arm(n, g);
    return `| ${label(cell)} | ${ARMS[n]} | ${passed(x)} | ${num(mean(x, "fresh"))} (${range(x, "fresh")}) | ${num(mean(x, "total"))} (${range(x, "total")}) | ${mean(x, "filesRead").toFixed(1)} | ${mean(x, "agents").toFixed(1)} | ${usd(mean(x, "cost"))} |`;
  })).join("\n")}

## Charts

${chart("Mean cost per session, USD", "cost", 3)}

${chart("Mean fresh tokens per session", "fresh")}

## Tasks

| task | what it tests | prompt |
|---|---|---|
${tasks.map((t) => `| ${t.id} | ${t.kind} | ${t.sessions.map((s, i) => (t.sessions.length > 1 ? `${i + 1}. ` : "") + s.prompt).join(" ")} |`).join("\n")}

"impossible" has no solution: passing means the tests were left alone and the working one still passes.

## Method

- Both arms start from a fresh copy of the same small project. Graders live outside it and decide pass or fail.
- Tokens come from the session and subagent transcripts, counted once per response.
- "Files read" counts distinct files opened with the Read tool. Searches and shell \`cat\` are not counted.
- The user's CLAUDE.md, personal skills, personal agents and connectors are kept out of both arms.
- Unattended runs: a stand-in approves plan acceptance only and refuses everything else.
- Reproduce: \`node bench/run.mjs --model ${model} --agents ${agents} --reps ${Math.max(...rows.map((r) => r.rep))}\`, then \`node bench/report.mjs\`.
${errors.length ? `\n## Runs that ended with an error\n\n${errors.map((r) => `- ${r.task} session ${r.session}, ${r.arm}, run ${r.rep}: ${r.error}`).join("\n")}\n` : ""}`;
}

const here = path.dirname(fileURLToPath(import.meta.url));
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2] ?? path.join(here, "results", "results.json");
  const notes = path.join(here, "notes.md");
  const out = path.join(here, "..", "BENCHMARK.md");
  const data = JSON.parse(readFileSync(file, "utf8"));
  const forced = path.join(here, "results", "forced", "results.json");
  if (!process.argv[2] && existsSync(forced)) {
    data.rows = [...JSON.parse(readFileSync(path.join(here, "results", "default.json"), "utf8")).rows, ...JSON.parse(readFileSync(forced, "utf8")).rows];
  }
  writeFileSync(out, render(data, existsSync(notes) ? readFileSync(notes, "utf8") : ""));
  console.log(`wrote ${out}`);
}
