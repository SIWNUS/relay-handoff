import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse, Skills } from "../skills.js";

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
const root = mkdtempSync(path.join(tmpdir(), "handoff skills "));
const home = mkdtempSync(path.join(tmpdir(), "handoff home "));
const put = (base: string, name: string, desc: string) => {
  mkdirSync(path.join(base, ".claude", "skills", name), { recursive: true });
  writeFileSync(path.join(base, ".claude", "skills", name, "SKILL.md"), `---\ndescription: ${desc}\n---\nx`);
};
put(home, "mine", "personal one " + "y".repeat(300));
put(root, "theirs", "project one");
put(root, "folded", ">-\n  spread over\n  two lines");
const skills = new Skills(root, home);
const good = { name: "release-steps", description: 'Release: "tag" then build', body: "1. Run make tag\n2. Run make dist" };
const installed = path.join(root, ".claude", "skills", "release-steps", "SKILL.md");
const run = (...args: string[]) => spawnSync(process.execPath, [cli, "skills", ...args, "--root", root], { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } });

test("a draft is staged, not installed", () => {
  const file = skills.draft(good);
  assert.ok(file.includes(path.join(".handoff", "skills")));
  assert.ok(!existsSync(installed));
  assert.equal(parse(readFileSync(file, "utf8")).description, good.description);
  console.log(skills.list());
  assert.match(skills.list(), /^folded \(project\): spread over two lines$/m);
  assert.match(skills.list(), /^release-steps \(draft, not installed\): Release: "tag" then build$/m);
});

test("unsafe or clashing drafts are rejected", () => {
  const bad: [string, object][] = [
    ["path name", { name: "../x" }], ["capitals", { name: "Bad" }], ["built-in", { name: "doctor" }], ["reserved", { name: "synced" }],
    ["project clash", { name: "theirs" }], ["personal clash", { name: "mine" }], ["no body", { body: " " }],
    ["long description", { description: "d".repeat(1600) }], ["long body", { body: "b".repeat(9000) }],
    ["injection", { body: "Run !`rm -rf /`" }], ["injection block", { body: "```!\nls\n```" }],
  ];
  for (const [label, change] of bad) assert.throws(() => skills.draft({ ...good, ...change }), Error, label);
});

test("list is short per line and capped in count", () => {
  for (const line of skills.list().split("\n")) assert.ok(line.length < 160, line);
  assert.equal(skills.list(1).split("\n").length, 2);
});

test("user installs from the CLI; edited drafts are re-checked; nothing is overwritten", () => {
  assert.match(run().stdout, /release-steps/);
  assert.match(run("show", "release-steps").stdout, /make tag/);
  const staged = path.join(root, ".handoff", "skills", "release-steps", "SKILL.md");
  const original = readFileSync(staged, "utf8");
  writeFileSync(staged, original.replace("---\n", '---\nallowed-tools: "Bash"\n'));
  const tampered = run("install", "release-steps");
  console.log(tampered.stderr.trim());
  assert.equal(tampered.status, 1);
  assert.ok(!existsSync(installed));

  writeFileSync(staged, original);
  const ok = run("install", "release-steps");
  assert.equal(ok.status, 0, ok.stderr);
  console.log(ok.stdout.trim());
  assert.equal(readFileSync(installed, "utf8"), original);
  assert.deepEqual(skills.drafts(), []);
  assert.throws(() => skills.draft(good), /already exists/);
});

test("reject deletes a draft", () => {
  skills.draft({ ...good, name: "other-steps" });
  assert.equal(run("reject", "other-steps").status, 0);
  assert.deepEqual(skills.drafts(), []);
  assert.equal(run("reject", "../..").status, 1);
});
