import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { askModels, getModel, setModels } from "../models.js";

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
const project = mkdtempSync(path.join(tmpdir(), "handoff models "));
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, "--root", project], { encoding: "utf8" });
const agent = (n: string) => path.join(project, ".claude", "agents", `handoff-${n}.md`);

const ALL = ["research", "planning", "implementation", "testing", "review", "skills"].map((n) => `${n}=inherit`);

test("first install needs a choice for every agent, and writes nothing without one", () => {
  for (const args of [[], ["research=opus"]]) {
    const r = run("init", ...args);
    assert.equal(r.status, 1);
    console.log(r.stderr);
    assert.match(r.stderr, /review=<model>/);
    assert.ok(!existsSync(path.join(project, ".claude")) && !existsSync(path.join(project, ".mcp.json")));
  }
  const r = run("init", ...ALL);
  assert.equal(r.status, 0, r.stderr);
  for (const n of ["research", "planning", "implementation", "testing", "review", "skills"]) assert.equal(getModel(project, n), "inherit");
});

test("models command sets the chosen agents, keeps edits, survives init", () => {
  appendFileSync(agent("research"), "my own note\n");
  const r = run("models", "research=opus", "testing=haiku");
  assert.equal(r.status, 0, r.stderr);
  console.log(r.stdout);
  assert.equal(run("init").status, 0, "re-running needs no choices");
  assert.deepEqual(["research", "planning", "testing"].map((n) => getModel(project, n)), ["opus", "inherit", "haiku"]);
  assert.match(readFileSync(agent("research"), "utf8"), /my own note/);
});

test("a bad name or model changes nothing", () => {
  for (const bad of ["nobody=opus", "review=gpt", "review="]) {
    const r = run("models", "planning=sonnet", bad);
    assert.equal(r.status, 1, bad);
  }
  assert.equal(getModel(project, "planning"), "inherit");
});

test("upgrading a five-agent install asks only for the new agent", () => {
  rmSync(agent("skills"));
  const r = run("init");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /relay-handoff init skills=<model>\n/);
  assert.equal(run("init", "skills=haiku").status, 0);
});

test("first-install questions don't accept an empty answer", async () => {
  const answers = ["", "bad", "opus"];
  let asked = 0;
  const pairs = await askModels(project, async () => { asked++; return answers.shift()!; }, ["research"], true);
  assert.deepEqual([pairs, asked], [["research=opus"], 3]);
});

test("interactive choice: Enter keeps, invalid input is asked again", async () => {
  const answers = ["", "nope", "opus", "", "", "sonnet", ""];
  const pairs = await askModels(project, async () => answers.shift() ?? "");
  assert.deepEqual(pairs, ["planning=opus", "review=sonnet"]);
  setModels(project, pairs);
  assert.equal(getModel(project, "review"), "sonnet");
});
