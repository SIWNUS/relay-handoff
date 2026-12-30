// Register the handoff server with an app, using that app's own `mcp add` command.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APPS, locate, type AppName } from "./apps.js";
import { version } from "./init.js";

/** From npm: the pinned package. From a source checkout: that checkout, so a branch can be tried. */
export function launch(here = path.dirname(fileURLToPath(import.meta.url))): string[] {
  return here.split(path.sep).includes("node_modules") ? ["npx", "-y", `relay-handoff@${version()}`, "serve"] : [process.execPath, path.join(here, "cli.js"), "serve"];
}

export function connect(app: string | undefined): string {
  if (!APPS.includes(app as AppName)) throw new Error(`usage: relay-handoff connect <${APPS.join("|")}>`);
  const bin = locate(app as AppName);
  if (!bin) throw new Error(`${app} is not installed or not on PATH`);
  const args = ["mcp", "add", ...(app === "claude" ? ["--scope", "user"] : []), "handoff", "--", ...launch()];
  const q = (s: string) => (bin.shell ? `"${s}"` : s);
  const r = spawnSync(q(bin.command), [...bin.pre, ...args].map(q), { encoding: "utf8", shell: bin.shell, windowsHide: true });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || r.error?.message || "failed").trim());
  return `added to ${app} for all your projects. Undo with: ${app} mcp remove handoff`;
}
