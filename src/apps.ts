// The coding apps relay can start. Each one runs as the user's own installed, already signed-in program:
// relay never sees, stores or asks for a login.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export type AppName = "claude" | "codex";
export const APPS: AppName[] = ["claude", "codex"];
/** How runs are paid for: the plan the app is signed in to, or an API key from the environment. */
export type Auth = "plan" | "key";
export interface RunOptions { root: string; model: string; access: "read" | "edit" | "test"; web?: boolean; testCommands: string[]; settingsFile: string }
export interface Outcome { ok: boolean; text: string; tokens: number; refused?: string[] }
export interface AppStatus { app: AppName; installed: boolean; signedIn: boolean; models: string[]; note: string }

/** Find the program. On Windows npm installs a .cmd file, which only a shell can start. */
export function locate(app: AppName, env = process.env): { command: string; pre: string[]; shell: boolean } | null {
  const custom = env[`RELAY_${app.toUpperCase()}_BIN`];
  if (custom) return /\.m?js$/.test(custom) ? { command: process.execPath, pre: [custom], shell: false } : { command: custom, pre: [], shell: /\.cmd$/i.test(custom) };
  const win = process.platform === "win32";
  const dirs = (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean);
  for (const ext of win ? [".exe", ".cmd"] : [""]) {
    for (const d of dirs) {
      const file = path.join(d, app + ext);
      if (existsSync(file)) return { command: file, pre: [], shell: ext === ".cmd" };
    }
  }
  return null;
}

const KEYS: Record<AppName, string[]> = { claude: ["ANTHROPIC_API_KEY"], codex: ["CODEX_API_KEY", "OPENAI_API_KEY"] };
export const keyNames = (app: AppName) => KEYS[app].join(" or ");
export const findKey = (app: AppName, env = process.env) => KEYS[app].map((k) => env[k]).find(Boolean);

/**
 * The user chooses plan or key for each app. With "plan", keys that happen to be set are removed, so they are never billed by surprise.
 * With "key", an app gets its own key only, never the other company's. Keys are read from the environment and never saved.
 */
export function childEnv(app: AppName, auth: Auth, env = process.env, home?: string): NodeJS.ProcessEnv {
  const out = { ...env, RELAY_WORKER: "1" } as NodeJS.ProcessEnv;
  for (const k of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CODEX_API_KEY", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_PROJECT_DIR"]) delete out[k];
  const key = auth === "key" ? findKey(app, env) : undefined;
  if (key) out[KEYS[app][0]] = key; // `codex exec` reads CODEX_API_KEY
  // A hosted Claude session hands its own sign-in to child programs through CLAUDE_* settings, and that beats the key.
  if (auth === "key") for (const k of Object.keys(out)) if ((/^CLAUDE_/.test(k) && k !== "CLAUDE_CODE_GIT_BASH_PATH") || k === "ANTHROPIC_AUTH_TOKEN") delete out[k];
  // A settings folder with no saved login: Claude Code then has only the key. (--bare would also do it, but turns the gates off.)
  if (auth === "key" && app === "claude" && home) out.CLAUDE_CONFIG_DIR = home;
  return out;
}

const quote = (s: string) => `"${s.replace(/"/g, '\\"')}"`;
const line = (bin: NonNullable<ReturnType<typeof locate>>, args: string[]): [string, string[]] =>
  bin.shell ? [quote(bin.command), [...bin.pre, ...args].map(quote)] : [bin.command, [...bin.pre, ...args]];

export function start(app: AppName, args: string[], cwd: string, auth: Auth, home: string): ChildProcess {
  const bin = locate(app);
  if (!bin) throw new Error(`${app} is not installed or not on PATH`);
  const [command, argv] = line(bin, args);
  // Its own process group on macOS and Linux, so a stop also reaches what it started.
  return spawn(command, argv, { cwd, env: childEnv(app, auth, process.env, home), shell: bin.shell, windowsHide: true, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
}

export function stop(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  else try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
}

/** Arguments for one unattended run. The prompt always goes through stdin. */
export function runArgs(app: AppName, o: RunOptions): string[] {
  if (app === "codex") {
    return ["exec", "--json", "--model", o.model, "--cd", o.root, "--sandbox", o.access === "read" ? "read-only" : "workspace-write",
      // The user's own config could load relay again inside the worker, or loosen the sandbox. Sign-in still applies.
      "--ignore-user-config", "--skip-git-repo-check", "--ephemeral", "-"];
  }
  const read = ["Read", "Grep", "Glob", ...(o.web ? ["WebSearch", "WebFetch"] : [])];
  const tools = [...read, ...(o.access === "edit" ? ["Edit", "Write"] : []), ...(o.access === "read" ? [] : ["Bash"])];
  const allow = [...read, ...(o.access === "read" ? [] : o.testCommands.flatMap((c) => [`Bash(${c})`, `Bash(${c} *)`]))];
  // acceptEdits only covers files inside the project. Anything else that would ask is refused.
  return ["-p", "--output-format", "json", "--model", o.model, "--permission-mode", o.access === "edit" ? "acceptEdits" : "dontAsk",
    "--tools", tools.join(","), "--allowedTools", allow.join(","), "--strict-mcp-config", "--settings", o.settingsFile, "--no-session-persistence"];
}

const sum = (u: any, keys: string[]) => keys.reduce((n, k) => n + (Number(u?.[k]) || 0), 0);

export function parseOutput(app: AppName, stdout: string): Outcome {
  if (app === "claude") {
    let r: any;
    try { r = JSON.parse(stdout); } catch { return { ok: false, text: stdout.trim(), tokens: 0 }; }
    if (Array.isArray(r)) r = r.find((e) => e.type === "result") ?? {};
    return { ok: !r.is_error && typeof r.result === "string", text: r.result ?? r.errors?.join("; ") ?? r.subtype ?? "",
      tokens: sum(r.usage, ["input_tokens", "output_tokens", "cache_creation_input_tokens"]),
      refused: (r.permission_denials ?? []).map((d: any) => String(d.tool_input?.command ?? d.tool_input?.file_path ?? d.tool_name)) };
  }
  let text = "", error = "", tokens = 0, done = false;
  for (const l of stdout.split("\n")) {
    let e: any;
    try { e = JSON.parse(l); } catch { continue; }
    if (e.type === "item.completed" && e.item?.type === "agent_message") text = e.item.text ?? "";
    else if (e.type === "turn.completed") { done = true; tokens += sum(e.usage, ["input_tokens", "output_tokens"]) - sum(e.usage, ["cached_input_tokens"]); }
    else if (e.type === "turn.failed") error = e.error?.message ?? "turn failed";
    else if (e.type === "error") error ||= e.message ?? "";
  }
  return { ok: done && !!text, text: done && text ? text : error || text, tokens };
}

function ask(app: AppName, args: string[]) {
  const [command, argv] = line(locate(app)!, args);
  return spawnSync(command, argv, { encoding: "utf8", env: childEnv(app, "plan"), shell: locate(app)!.shell, timeout: 20_000, windowsHide: true, maxBuffer: 32e6 });
}

// Claude Code has no command that lists models, so these are its aliases. Full claude-... ids work too.
const CLAUDE_MODELS = ["opus", "sonnet", "haiku", "fable"];

export function models(app: AppName): string[] {
  if (app === "claude") return CLAUDE_MODELS;
  if (!locate(app)) return [];
  try {
    const all = JSON.parse(ask("codex", ["debug", "models"]).stdout).models as { slug: string; visibility?: string }[];
    return all.filter((m) => m.visibility === "list").map((m) => m.slug);
  } catch {
    return [];
  }
}

export function status(app: AppName, auth: Auth = "plan"): AppStatus {
  if (!locate(app)) return { app, installed: false, signedIn: false, models: [], note: "not installed" };
  if (auth === "key") {
    const found = !!findKey(app);
    return { app, installed: true, signedIn: found, models: models(app), note: found ? "ready, API key" : `API key chosen, but ${keyNames(app)} is not set here` };
  }
  const r = ask(app, app === "claude" ? ["auth", "status"] : ["login", "status"]);
  let signedIn = r.status === 0;
  if (app === "claude") try { signedIn = JSON.parse(r.stdout).loggedIn === true; } catch { signedIn = false; }
  const login = app === "claude" ? "claude auth login" : "codex login";
  return { app, installed: true, signedIn, models: models(app), note: signedIn ? "ready, signed-in account" : `not signed in: run \`${login}\`` };
}
