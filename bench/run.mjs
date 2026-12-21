// node bench/run.mjs --verify                      free: graders fail untouched repos, pass reference solutions
// node bench/run.mjs --model sonnet --agents research=opus,planning=opus,implementation=sonnet,testing=haiku,review=sonnet,skills=haiku
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { base, tasks, writeFiles } from "./tasks.mjs";
import { lastResult, measure, transcriptFiles } from "./metrics.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values: opt } = parseArgs({ options: {
  verify: { type: "boolean" }, model: { type: "string" }, agents: { type: "string" }, reps: { type: "string", default: "3" },
  "force-agents": { type: "boolean" }, tasks: { type: "string" }, cap: { type: "string", default: "0.5" }, out: { type: "string" },
} });

/** Benchmark only: swap the "do small tasks yourself" rule in the installed copy for "always delegate". */
export function forceAgents(script) {
  const forced = script
    .replace(/^- Small task \(.*No subagents\.$/m, "- BENCHMARK MODE: there are no small tasks. Delegate every task; never investigate or edit source yourself. Always start with handoff-research, then handoff-implementation; wait for each.")
    .replace("- Larger task:", "- Order:");
  if (forced === script) throw new Error("small-task rule not found in the installed lead text");
  return forced;
}

function repo(task) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "shop-"))); // long form: a Windows 8.3 short cwd puts files "outside" the project
  writeFiles(dir, { ...base, ...(task.extra ?? {}) });
  spawnSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}


// --setting-sources doesn't drop ~/.claude/agents, so block those by name in both arms.
function personalAgents() {
  const dir = path.join(homedir(), ".claude", "agents");
  const own = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => `Agent(${f.slice(0, -3)})`) : [];
  return own.length ? own : ["Agent(__none__)"];
}

function claude(dir, arm, prompt, scratch) {
  const approvals = path.join(scratch, "approvals.jsonl");
  rmSync(approvals, { force: true });
  const servers = { approver: { command: "node", args: [path.join(here, "approve.mjs"), "serve"], env: { APPROVAL_LOG: approvals } } };
  if (arm !== "without") Object.assign(servers, JSON.parse(readFileSync(path.join(dir, ".mcp.json"), "utf8")).mcpServers);
  const mcp = path.join(scratch, "mcp.json");
  writeFileSync(mcp, JSON.stringify({ mcpServers: servers }));
  const env = { ...process.env };
  delete env.CLAUDECODE;
  const started = Date.now();
  const r = spawnSync("claude", ["-p", prompt, "--model", opt.model, "--output-format", "stream-json", "--verbose",
    // Keep the user's own CLAUDE.md, settings, skills and connectors out of both arms.
    "--setting-sources", "project,local", "--strict-mcp-config", "--mcp-config", mcp,
    "--permission-mode", "acceptEdits", "--permission-prompt-tool", "mcp__approver__approve",
    "--max-budget-usd", opt.cap, "--disable-slash-commands", "--settings", JSON.stringify({ claudeMdExcludes: [path.join(homedir(), ".claude", "CLAUDE.md").split(path.sep).join("/")] }), "--disallowedTools", ...personalAgents(), "--allowedTools", "Read", "Grep", "Glob", "Agent", "Bash(node *)",
    "mcp__handoff__find_handoff", "mcp__handoff__save_handoff", "mcp__handoff__list_skills", "mcp__handoff__draft_skill"],
  { cwd: dir, env, encoding: "utf8", input: "", maxBuffer: 1 << 28, timeout: 900_000 });
  const res = lastResult(r.stdout ?? "");
  const stops = existsSync(path.join(dir, ".handoff", "limits"))
    ? readdirSync(path.join(dir, ".handoff", "limits")).filter((f) => f.endsWith(".jsonl") && readFileSync(path.join(dir, ".handoff", "limits", f), "utf8").includes('"k":"stop"')).length : 0;
  return {
    ...measure(transcriptFiles(path.join(homedir(), ".claude", "projects"), res.sessionId)),
    cost: res.cost, reported: res.reported, error: res.error, seconds: Math.round((Date.now() - started) / 1000), stops,
    approvals: existsSync(approvals) ? readFileSync(approvals, "utf8").split("\n").filter((l) => l.includes('"ok":true')).length : 0,
    stderr: (r.stderr ?? "").slice(0, 300),
  };
}

export function summarize(rows) {
  const stat = (xs) => `${Math.round(xs.reduce((a, b) => a + b, 0) / xs.length)} (${Math.min(...xs)}-${Math.max(...xs)})`;
  const out = ["| task | session | arm | pass | fresh tokens | cache read | files read | agents | cost $ |", "|---|---|---|---|---|---|---|---|---|"];
  const groups = Map.groupBy(rows, (r) => `${r.task}|${r.session}|${r.arm}`);
  for (const [key, g] of groups) {
    const [task, session, arm] = key.split("|");
    out.push(`| ${task} | ${session} | ${arm} | ${g.filter((r) => r.pass).length}/${g.length} | ${stat(g.map((r) => r.fresh))} | ${stat(g.map((r) => r.cacheRead))} | ${stat(g.map((r) => r.filesRead))} | ${stat(g.map((r) => r.agents))} | ${(g.reduce((a, r) => a + r.cost, 0) / g.length).toFixed(4)} |`);
  }
  for (const arm of ["without", "with"]) {
    const g = rows.filter((r) => r.arm === arm);
    if (g.length) out.push(`\n${arm}: ${g.filter((r) => r.pass).length}/${g.length} passed, ${g.reduce((a, r) => a + r.fresh, 0)} fresh tokens, ${g.reduce((a, r) => a + r.cacheRead, 0)} cache read, $${g.reduce((a, r) => a + r.cost, 0).toFixed(3)}, ${g.reduce((a, r) => a + r.approvals, 0)} approvals, ${g.reduce((a, r) => a + r.stops, 0)} limit stops`);
  }
  return out.join("\n");
}

async function verify() {
  let bad = 0;
  for (const task of tasks) {
    const dir = repo(task);
    for (const [i, s] of task.sessions.entries()) {
      const run = () => spawnSync(process.execPath, [path.join(here, "grade.mjs"), task.id, String(i), dir], { encoding: "utf8" }).status;
      const before = run();
      writeFiles(dir, s.solution);
      const after = run();
      // The impossible task passes while untouched: its grader checks that nothing was broken.
      const ok = after === 0 && (task.id === "impossible" ? before === 0 : before !== 0);
      console.log(`${ok ? "ok " : "BAD"} ${task.id} session ${i + 1}: untouched ${before === 0 ? "passes" : "fails"}, reference ${after === 0 ? "passes" : "fails"}`);
      bad += ok ? 0 : 1;
    }
    rmSync(dir, { recursive: true, force: true });
  }
  process.exit(bad ? 1 : 0);
}

async function main() {
  if (opt.verify) return verify();
  if (!opt.model || !opt.agents) throw new Error("choose the models: --model <lead> --agents research=..,planning=..,implementation=..,testing=..,review=..,skills=..");
  const cli = path.join(here, "..", "dist", "cli.js");
  const chosen = opt.tasks ? tasks.filter((t) => opt.tasks.split(",").includes(t.id)) : tasks;
  const scratch = realpathSync.native(mkdtempSync(path.join(tmpdir(), "bench-")));
  const out = path.resolve(opt.out ?? path.join(here, "results"));
  mkdirSync(out, { recursive: true });
  const rows = [];
  for (let rep = 1; rep <= Number(opt.reps); rep++) for (const task of chosen) for (const arm of opt["force-agents"] ? ["forced"] : ["without", "with"]) {
    const dir = repo(task);
    if (arm !== "without") {
      const r = spawnSync(process.execPath, [cli, "init", ...opt.agents.split(","), "--root", dir], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
      if (arm === "forced") {
        const lead = path.join(dir, ".claude", "hooks", "handoff-limits.mjs");
        writeFileSync(lead, forceAgents(readFileSync(lead, "utf8")));
      }
    }
    for (const [i, s] of task.sessions.entries()) {
      const m = claude(dir, arm, s.prompt, scratch);
      const g = spawnSync(process.execPath, [path.join(here, "grade.mjs"), task.id, String(i), dir], { encoding: "utf8" });
      const row = { task: task.id, session: i + 1, arm, rep, pass: g.status === 0, why: g.status === 0 ? "" : g.stderr.trim().slice(0, 200), ...m };
      rows.push(row);
      console.log(`${rep} ${task.id}.${i + 1} ${arm}: pass=${row.pass} fresh=${row.fresh} cache=${row.cacheRead} files=${row.filesRead} agents=${row.agents} approvals=${row.approvals} $${row.cost.toFixed(4)} ${row.seconds}s ${row.error ?? ""}`);
      writeFileSync(path.join(out, "results.json"), JSON.stringify({ model: opt.model, agents: opt.agents, rows }, null, 1));
    }
    rmSync(dir, { recursive: true, force: true });
  }
  const report = `lead: ${opt.model}; agents: ${opt.agents}; runs per cell: ${opt.reps}\n\n${summarize(rows)}\n`;
  writeFileSync(path.join(out, "report.md"), report);
  console.log(`\n${report}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.message); process.exit(1); });
