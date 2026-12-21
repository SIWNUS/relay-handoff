import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { agentFiles, DRAFT, FIND, LIST, SAVE, SERVER } from "./agents.js";
import { isOurServer } from "./init.js";

/** Undo `init`. Keeps .handoff/ (your saved handoffs) unless `purge`, and keeps agent files you edited. */
export function uninstall(root: string, purge = false): string[] {
  const done: string[] = [];
  const readJson = (f: string) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null);
  const write = (f: string, v: unknown) => writeFileSync(f, JSON.stringify(v, null, 2) + "\n");
  const settingsFile = path.join(root, ".claude", "settings.local.json");
  const mcpFile = path.join(root, ".mcp.json");
  const settings = readJson(settingsFile), mcp = readJson(mcpFile); // parse both before changing anything

  if (settings) {
    for (const event of Object.keys(settings.hooks ?? {})) {
      const groups = settings.hooks[event].flatMap((g: any) => {
        const rest = (g.hooks ?? []).filter((h: any) => !/handoff-(gate|limits)\.mjs/.test(JSON.stringify(h)));
        return rest.length ? [{ ...g, hooks: rest }] : [];
      });
      if (groups.length) settings.hooks[event] = groups;
      else delete settings.hooks[event];
    }
    if (settings.permissions?.allow) settings.permissions.allow = settings.permissions.allow.filter((t: string) => ![FIND, SAVE, LIST, DRAFT].includes(t));
    if (settings.enabledMcpjsonServers) settings.enabledMcpjsonServers = settings.enabledMcpjsonServers.filter((s: string) => s !== SERVER);
    write(settingsFile, settings);
    done.push(`cleaned ${settingsFile}`);
  }
  if (mcp?.mcpServers?.[SERVER] && isOurServer(mcp.mcpServers[SERVER])) {
    delete mcp.mcpServers[SERVER];
    if (!Object.keys(mcp.mcpServers).length && Object.keys(mcp).length === 1) rmSync(mcpFile);
    else write(mcpFile, mcp);
    done.push(`cleaned ${mcpFile}`);
  }
  const remove = (f: string) => { if (existsSync(f)) { rmSync(f, { recursive: true, force: true }); done.push(`removed ${f}`); } };
  for (const s of ["handoff-gate.mjs", "handoff-limits.mjs"]) remove(path.join(root, ".claude", "hooks", s));
  const plain = (t: string) => t.replace(/\r/g, "").replace(/^model:.*$/m, "");
  for (const a of agentFiles()) {
    const f = path.join(root, ".claude", "agents", a.file);
    if (!existsSync(f)) continue;
    if (plain(readFileSync(f, "utf8")) === plain(a.text)) remove(f);
    else done.push(`kept ${f} (edited)`);
  }
  if (purge) remove(path.join(root, ".handoff"));
  return done;
}
