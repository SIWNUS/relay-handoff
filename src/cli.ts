#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { demo } from "./demo.js";
import { init, version } from "./init.js";
import { collect, report } from "./stats.js";
import { uninstall } from "./uninstall.js";
import { askModels, listModels, parsePairs, setModels, unchosen } from "./models.js";
import { serve } from "./server.js";
import { describeRelay, setRelay } from "./relay.js";
import { connect } from "./connect.js";
import { Skills } from "./skills.js";

const usage = "usage: relay-handoff [serve|init|models] [agent=model ...] | connect <claude|codex> | relay [on|off] [role=app/model ...] [app=plan|key ...] | skills [show|install|reject <name>] | stats [--json] | on | off | uninstall [--purge] | demo [--root <project dir>]";
const { values, positionals } = parseArgs({ options: { root: { type: "string" }, json: { type: "boolean" }, purge: { type: "boolean" }, version: { type: "boolean" } }, allowPositionals: true });
const cmd = positionals[0] ?? "serve";
if (values.root) process.env.CLAUDE_PROJECT_DIR = path.resolve(values.root);

if (values.version) {
  console.log(version());
} else if (cmd === "serve") {
  await serve();
} else if (cmd === "demo") {
  console.log(demo().join("\n"));
} else if (cmd === "stats") {
  const sessions = collect(path.resolve(values.root ?? process.cwd()));
  console.log(values.json ? JSON.stringify(sessions, null, 1) : report(sessions));
} else if (cmd === "on" || cmd === "off") {
  const file = path.join(path.resolve(values.root ?? process.cwd()), ".handoff", "config.json");
  try {
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), enabled: cmd === "on" }, null, 2) + "\n");
    console.log(cmd === "on" ? "handoff on for new sessions" : "handoff off for new sessions: no lead rules, no limits (gates still ask)");
  } catch {
    console.error("not set up here: run `npx relay-handoff init` first");
    process.exit(1);
  }
} else if (cmd === "uninstall") {
  console.log(uninstall(path.resolve(values.root ?? process.cwd()), values.purge).join("\n") || "nothing to remove");
} else if (cmd === "relay" || cmd === "connect") {
  const root = path.resolve(values.root ?? process.cwd());
  try {
    if (cmd === "connect") console.log(connect(positionals[1]));
    else {
      if (positionals.length > 1) setRelay(root, positionals.slice(1));
      console.log(describeRelay(root));
      if (positionals.length > 1) console.log("start a new session for the lead agent to pick this up");
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
} else if (cmd === "skills") {
  const skills = new Skills(path.resolve(values.root ?? process.cwd()));
  const [, action, name = ""] = positionals;
  try {
    if (!action) console.log(skills.drafts().join("\n") || "no skill drafts");
    else if (action === "show") console.log(skills.show(name));
    else if (action === "install") console.log(`installed ${skills.install(name)}`);
    else if (action === "reject") { skills.reject(name); console.log(`rejected ${name}`); }
    else throw new Error(usage);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
} else if (cmd === "init" || cmd === "models") {
  const root = path.resolve(values.root ?? process.cwd());
  const prompt = async (agents?: string[], required?: boolean) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const closed = new Promise<never>((_, no) => rl.once("close", () => no(new Error("cancelled: nothing was changed"))));
    closed.catch(() => {});
    try {
      return await askModels(root, (q) => Promise.race([rl.question(q), closed]), agents, required);
    } finally {
      rl.close();
    }
  };
  try {
    let pairs = positionals.slice(1);
    const chosen = parsePairs(pairs).map(([n]) => n);
    if (cmd === "init") {
      // Every new agent needs an explicit choice, made before anything is written.
      const need = unchosen(root).filter((n) => !chosen.includes(n));
      if (need.length) {
        if (!process.stdin.isTTY) throw new Error(`choose a model for each agent (nothing was changed):\n  relay-handoff init ${need.map((n) => `${n}=<model>`).join(" ")}\nmodels: inherit, sonnet, opus, haiku, fable`);
        pairs = [...pairs, ...(await prompt(need, true))];
      }
      for (const f of init(root)) console.log(`wrote ${f}`);
    } else if (!pairs.length && process.stdin.isTTY) pairs = await prompt();
    setModels(root, pairs);
    console.log(listModels(root));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
} else {
  console.error(`unknown command: ${cmd}\n${usage}`);
  process.exit(1);
}
