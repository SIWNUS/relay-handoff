#!/usr/bin/env node
// Hook script for the per-task limits. `init` copies the compiled file into the project: Node built-ins only.
// It fails open: a broken estimator must never block work (the gate is the fail-closed part).
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, writeFileSync } from "node:fs";
import path from "node:path";

export const DEFAULTS = { tokenBudget: 200_000, maxRetries: 2, noProgressCalls: 15 };
export type Config = typeof DEFAULTS;
type Ev = { k: "call" | "ok" | "fail"; sig: string; edit?: boolean; id?: string; a?: string } | { k: "stop"; why: string };
interface Tokens { offset: number; started: boolean; since?: string; ids: Record<string, number> }

export const LEAD = `handoff: you are the team lead.
- Before researching anything, call find_handoff. Reuse FRESH results; re-check STALE ones.
- Small task (1-2 files, obvious change, or a question): do it yourself. No subagents.
- Larger task: handoff-research -> handoff-planning -> handoff-implementation -> handoff-testing -> handoff-review. Skip stages you don't need.
- After planning, show the user the plan's handoff id and a 3-line summary, then start handoff-implementation (it asks for approval).
- If research reports a skill gap, run handoff-skills with the handoff id, then give the user the draft names and \`npx relay-handoff skills show|install <name>\`. Never install skills yourself.
- Never pass a model to these agents; the user sets each one.
- Give each agent the goal and handoff id, never pasted files or transcripts.
- After your own non-trivial work, call save_handoff.`;

const EDIT = /^(Edit|Write|NotebookEdit)$/;
const readJson = (f: string): any => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };

/** `relay-handoff off` sets this: no lead rules and no limits (the gates still ask). */
export const isEnabled = (root: string): boolean => readJson(path.join(root, ".handoff", "config.json"))?.enabled !== false;

/** SessionStart: note the session for `stats`, then return the lead rules (stdout becomes context). */
export function startSession(stdin: string, root: string): string {
  const enabled = isEnabled(root);
  try {
    const e = JSON.parse(stdin);
    const log = path.join(root, ".handoff", "sessions.jsonl");
    let seen = "";
    try { seen = readFileSync(log, "utf8"); } catch {}
    if (e.session_id && !seen.includes(`"${e.session_id}"`)) {
      mkdirSync(path.dirname(log), { recursive: true });
      appendFileSync(log, JSON.stringify({ session: e.session_id, time: new Date().toISOString(), enabled }) + "\n");
    }
  } catch {} // no usable input: still give the rules
  if (!enabled || process.env.RELAY_WORKER) return ""; // a relay worker is not the lead
  // With orchestration on, the handoff server's own instructions replace these: they name different tools.
  return readJson(path.join(root, ".handoff", "relay.json"))?.orchestration === true ? "" : LEAD;
}

export function loadConfig(root: string): Config {
  const user = readJson(path.join(root, ".handoff", "config.json")) ?? {};
  const out = { ...DEFAULTS };
  for (const k of Object.keys(out) as (keyof Config)[]) if (typeof user[k] === "number" && user[k] > 0) out[k] = user[k];
  return out;
}

export function signature(tool: string, input: Record<string, unknown> = {}): string {
  const { description, ...rest } = input; // Claude rewords descriptions between identical calls
  return tool + " " + stable(rest);
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (!v || typeof v !== "object") return JSON.stringify(v) ?? "null";
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
}

/**
 * Read only the new bytes of a transcript. In the main one a task starts at the user line
 * carrying this prompt id; in a subagent's, pass `since` (the task's start time).
 */
export function scanTokens(transcript: string, promptId: string, prev?: Tokens | null, since?: string): Tokens {
  const t: Tokens = prev ?? { offset: 0, started: since !== undefined, ids: {} };
  const fd = openSync(transcript, "r");
  try {
    const size = fstatSync(fd).size;
    if (size <= t.offset) return t;
    const buf = Buffer.alloc(size - t.offset);
    readSync(fd, buf, 0, buf.length, t.offset);
    const end = buf.lastIndexOf(10) + 1; // whole lines only
    t.offset += end;
    for (const line of buf.subarray(0, end).toString("utf8").split("\n")) {
      if (!line.includes(promptId) && !(t.started && line.includes('"usage"'))) continue;
      let e: any;
      try { e = JSON.parse(line); } catch { continue; }
      if (since === undefined && !t.started && e.type === "user" && e.promptId === promptId) { t.started = true; t.since = e.timestamp; }
      if (since !== undefined && e.timestamp < since) continue;
      const u = e.message?.usage;
      if (!t.started || e.type !== "assistant" || !u || !e.message.id) continue;
      // One response spans several lines with the same id: count it once.
      const n = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      t.ids[e.message.id] = Math.max(t.ids[e.message.id] ?? 0, n);
    }
  } finally {
    closeSync(fd);
  }
  return t;
}

export const total = (t: Tokens) => Object.values(t.ids).reduce((a, b) => a + b, 0);

/** Which limit the latest call trips, or null. `events` ends with that call. */
export function verdict(all: Ev[], tokens: number, cfg: Config): string | null {
  // Each agent has its own streak and retry count; parallel agents reading one file aren't "stuck".
  const agent = [...all].reverse().find((e) => e.k === "call");
  const events = all.filter((e) => e.k !== "stop" && e.a === (agent as { a?: string } | undefined)?.a);
  const seen = new Set<string>();
  const fails = new Map<string, number>();
  let stale = 0, last = "";
  for (const e of events) {
    if (e.k === "call") { last = e.sig; stale = seen.has(e.sig) ? stale + 1 : 0; seen.add(e.sig); }
    else if (e.k === "fail") fails.set(e.sig, (fails.get(e.sig) ?? 0) + 1);
    else if (e.k === "ok") { fails.delete(e.sig); if (e.edit) stale = 0; }
  }
  if (tokens >= cfg.tokenBudget) return `token budget reached (about ${tokens} of ${cfg.tokenBudget})`;
  if ((fails.get(last) ?? 0) > cfg.maxRetries) return `this call already failed ${fails.get(last)} times (max ${cfg.maxRetries} retries)`;
  if (stale >= cfg.noProgressCalls) return `no progress in ${stale} tool calls`;
  return null;
}

const stopText = (why: string) => `handoff limit: ${why}. Do not call any more tools. Tell the user where you got stuck.`;

/**
 * The task a prompt belongs to. A background agent finishing starts a new "prompt" with its own id;
 * that turn continues the task, otherwise every agent would reset the limits.
 */
export function resolveTask(dir: string, session: string, promptId: string, transcript: string): string {
  const file = path.join(dir, `${session.replace(/[^\w-]/g, "_")}.tasks.json`);
  const map: { last?: string; ids: Record<string, string> } = readJson(file) ?? { ids: {} };
  if (map.ids[promptId]) return map.ids[promptId];
  let line: any;
  try {
    for (const l of readFileSync(transcript, "utf8").split("\n")) {
      if (!l.includes(promptId)) continue;
      let e: any;
      try { e = JSON.parse(l); } catch { continue; }
      if (e.type !== "user" || e.promptId !== promptId) continue;
      line ??= e;
      if (e.turnOrigin === "task_notification" || e.origin?.kind === "task-notification") { line = e; break; }
    }
  } catch {}
  if (!line) return promptId; // not written yet: decide on a later call
  const continues = line.turnOrigin === "task_notification" || line.origin?.kind === "task-notification";
  const task = continues && map.last ? map.last : promptId;
  map.ids[promptId] = task;
  map.last = task;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(map));
  return task;
}

/** Update the token counts for the main transcript and, if given, one subagent; return the task total. */
function countTokens(base: string, promptId: string, transcript: string, agentId?: string, agentTranscript?: string): number {
  const scan = (name: string, file: string, since?: string) => {
    const state = `${base}.tokens-${name.replace(/[^\w-]/g, "_")}.json`; // one per transcript: agents run in parallel
    const t = scanTokens(file, promptId, readJson(state), since);
    writeFileSync(state, JSON.stringify(t));
    return t;
  };
  try {
    const main = scan("main", transcript);
    if (agentId && main.since) {
      scan(agentId, agentTranscript ?? path.join(transcript.replace(/\.jsonl$/, ""), "subagents", `agent-${agentId}.jsonl`), main.since);
    }
  } catch {} // a missing transcript: count what we have
  const prefix = `${path.basename(base)}.tokens-`;
  try {
    return readdirSync(path.dirname(base)).filter((f) => f.startsWith(prefix))
      .reduce((sum, f) => sum + total(readJson(path.join(path.dirname(base), f)) ?? { ids: {} }), 0);
  } catch {
    return 0;
  }
}

export function runLimits(mode: string, event: any, root: string): object | null {
  const { session_id, prompt_id, tool_name, transcript_path } = event;
  if (!session_id || !prompt_id || (mode !== "batch" && mode !== "agentstop" && !tool_name)) return null;
  const a: string | undefined = event.agent_id;
  if (!isEnabled(root)) return null;
  const dir = path.join(root, ".handoff", "limits");
  const task = resolveTask(dir, session_id, prompt_id, transcript_path);
  const base = path.join(dir, `${session_id}-${task}`.replace(/[^\w-]/g, "_"));
  const log = `${base}.jsonl`;
  // Append-only, so parallel tool calls don't overwrite each other's counts.
  const add = (e: Ev) => { mkdirSync(dir, { recursive: true }); appendFileSync(log, JSON.stringify(e) + "\n"); };
  if (mode === "agentstop") { // the agent's last reply comes after its last tool call
    mkdirSync(dir, { recursive: true });
    countTokens(base, task, transcript_path, a, event.agent_transcript_path);
    return null;
  }
  const sig = mode === "batch" ? "" : signature(tool_name, event.tool_input);
  const read = (): Ev[] => {
    try { return readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
  };

  // Calls rejected by input validation (e.g. an Edit whose text isn't found) fire no
  // Pre/PostToolUse hook at all. Only the batch hook sees them.
  if (mode === "batch") {
    for (const c of event.tool_calls ?? []) {
      const res = typeof c.tool_response === "string" ? c.tool_response : JSON.stringify(c.tool_response ?? "");
      if (!res.includes("<tool_use_error>")) continue;
      // A call PreToolUse saw is already counted by the other hooks.
      if (read().some((e) => e.k !== "stop" && e.id === c.tool_use_id)) continue;
      const bad = signature(c.tool_name, c.tool_input);
      add({ k: "call", sig: bad, id: c.tool_use_id, a });
      add({ k: "fail", sig: bad, id: c.tool_use_id, a });
      const events = read();
      const why = events.some((e) => e.k === "stop") ? null : verdict(events, 0, loadConfig(root));
      if (why) {
        add({ k: "stop", why });
        // Let Claude answer once; any further tool call gets `continue: false` from `check`.
        return { hookSpecificOutput: { hookEventName: "PostToolBatch", additionalContext: stopText(why) } };
      }
    }
    return null;
  }

  if (mode === "ok") add({ k: "ok", sig, edit: EDIT.test(tool_name), id: event.tool_use_id, a });
  else if (mode === "fail") { if (!event.is_interrupt) add({ k: "fail", sig, id: event.tool_use_id, a }); }
  else if (mode === "check") {
    const events = read();
    const stopped = events.find((e) => e.k === "stop");
    if (stopped) {
      const why = `handoff limit: ${(stopped as { why: string }).why}. Send a new message to reset.`;
      return { continue: false, stopReason: why };
    }
    add({ k: "call", sig, id: event.tool_use_id, a });
    events.push({ k: "call", sig, a });

    const tokens = countTokens(base, task, transcript_path, a);

    const why = verdict(events, tokens, loadConfig(root));
    if (why) {
      add({ k: "stop", why });
      return { hookSpecificOutput: {
        hookEventName: "PreToolUse", permissionDecision: "deny",
        permissionDecisionReason: stopText(why),
      } };
    }
  }
  return null;
}

if (process.argv[2] === "lead") {
  let stdin = "";
  try { stdin = readFileSync(0, "utf8"); } catch {}
  process.stdout.write(startSession(stdin, process.env.CLAUDE_PROJECT_DIR || process.cwd()));
} else if (["check", "ok", "fail", "batch", "agentstop"].includes(process.argv[2])) {
  try {
    const event = JSON.parse(readFileSync(0, "utf8"));
    const out = runLimits(process.argv[2], event, process.env.CLAUDE_PROJECT_DIR || event.cwd || process.cwd());
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (e) {
    process.stderr.write(`handoff limits error: ${(e as Error).message}`);
    process.exitCode = 1; // non-blocking
  }
}
