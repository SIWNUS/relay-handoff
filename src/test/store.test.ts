import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FIELD_CAP, Store, formatMatch } from "../store.js";

function tmp(): string {
  return mkdtempSync(path.join(tmpdir(), "handoff-test-"));
}

test("records all fields and hashes changed files", () => {
  const dir = tmp();
  mkdirSync(path.join(dir, "src"));
  writeFileSync(path.join(dir, "src", "a.ts"), "export const a = 1;\n");
  const s = new Store(dir);
  const h = s.save({
    task: "Fix login timeout",
    research: ["src/a.ts"],
    findings: [{ topic: "cause", text: "token TTL too short" }],
    plan: "raise TTL",
    changes: [{ file: path.join(dir, "src", "a.ts"), function: "a", line: 1 }],
    tests: [{ name: "login.spec", result: "pass" }],
  });
  assert.equal(h.changes[0].file, "src/a.ts", "paths stored project-relative with /");
  assert.ok(h.changes[0].time);
  assert.match(h.file_hashes["src/a.ts"], /^[0-9a-f]{64}$/);
  assert.equal(h.git_commit, null, "non-git dir stores null");
  assert.equal(s.load().length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test("FRESH, then STALE after a tracked file is edited or deleted", () => {
  const dir = tmp();
  writeFileSync(path.join(dir, "a.ts"), "1");
  writeFileSync(path.join(dir, "b.ts"), "2");
  const s = new Store(dir);
  s.save({ task: "cache bug", changes: [{ file: "a.ts" }], files: ["b.ts"] });
  let m = s.find("cache")[0];
  assert.deepEqual(m.stale, { changed: [], missing: [] });
  assert.match(formatMatch(m, 0), /FRESH/);

  writeFileSync(path.join(dir, "a.ts"), "1 edited");
  unlinkSync(path.join(dir, "b.ts"));
  m = s.find("cache")[0];
  assert.deepEqual(m.stale, { changed: ["a.ts"], missing: ["b.ts"] });
  assert.match(formatMatch(m, 0), /STALE \(a\.ts changed, b\.ts missing\)/);

  // Re-saving takes a fresh snapshot.
  s.save({ task: "Cache bug!" });
  m = s.find("cache")[0];
  assert.deepEqual(m.stale, { changed: [], missing: [] }, "missing file dropped, edited file re-hashed");
  rmSync(dir, { recursive: true, force: true });
});

test("same task updates one record; newer findings replace older on same topic", () => {
  const dir = tmp();
  const s = new Store(dir);
  s.save({ task: "Slow search", findings: [{ topic: "cause", text: "missing index" }, { topic: "scope", text: "api only" }] }, "2026-01-01T00:00:00Z");
  const h = s.save({ task: "slow  search.", findings: [{ topic: "Cause", text: "N+1 query" }], plan: "batch" }, "2026-01-02T00:00:00Z");
  assert.equal(s.load().length, 1);
  assert.deepEqual(h.findings.map((f) => f.text), ["api only", "N+1 query"]);
  assert.equal(h.plan, "batch");
  assert.equal(h.created, "2026-01-01T00:00:00Z");
  assert.equal(h.updated, "2026-01-02T00:00:00Z");
  rmSync(dir, { recursive: true, force: true });
});

test("returns at most 3 matches, best first, and output is capped", () => {
  const dir = tmp();
  const s = new Store(dir);
  for (let i = 0; i < 5; i++) s.save({ task: `payment flow part ${i}`, plan: "x".repeat(2000) }, `2026-01-0${i + 1}T00:00:00Z`);
  s.save({ task: "unrelated docs", plan: "payment mentioned" });
  const m = s.find("payment flow", 10);
  assert.equal(m.length, 3);
  assert.deepEqual(m.map((x) => x.handoff.task), ["payment flow part 4", "payment flow part 3", "payment flow part 2"]);
  const text = formatMatch(m[0], 0);
  for (const line of text.split("\n")) assert.ok(line.length <= FIELD_CAP + 20, `line too long: ${line.length}`);
  assert.equal(s.find("nothing-here").length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test("research files are hashed, and .handoff ignores itself", () => {
  const dir = tmp();
  writeFileSync(path.join(dir, "a.ts"), "1");
  const s = new Store(dir);
  s.save({ task: "why slow", research: ["a.ts:12", "https://example.com/doc"], findings: [{ topic: "cause", text: "loop" }] });
  writeFileSync(path.join(dir, "a.ts"), "2");
  assert.deepEqual(s.find("slow")[0].stale, { changed: ["a.ts"], missing: [] });
  assert.equal(readFileSync(path.join(dir, ".handoff", ".gitignore"), "utf8"), "*\n");
  rmSync(dir, { recursive: true, force: true });
});

test("find by id; .git and .handoff files are not tracked", () => {
  const dir = tmp();
  mkdirSync(path.join(dir, ".git"));
  writeFileSync(path.join(dir, ".git", "HEAD"), "ref");
  writeFileSync(path.join(dir, "a.ts"), "1");
  const s = new Store(dir);
  const h = s.save({ task: "alpha", research: [".git/HEAD:1", "a.ts"] });
  s.save({ task: "beta" });
  assert.deepEqual(Object.keys(h.file_hashes), ["a.ts"]);
  assert.deepEqual(s.find(` ${h.id} `).map((m) => m.handoff.task), ["alpha"]);
  rmSync(dir, { recursive: true, force: true });
});

test("records git commit when in a repo", () => {
  const dir = tmp();
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "pipe" }).toString().trim();
  git("init", "-q");
  writeFileSync(path.join(dir, "a.txt"), "a");
  git("add", ".");
  git("commit", "-qm", "init");
  const h = new Store(dir).save({ task: "git check", files: ["a.txt"] });
  assert.equal(h.git_commit, git("rev-parse", "HEAD"));
  rmSync(dir, { recursive: true, force: true });
});

test("worst-case header stays capped; stopword-only query doesn't return everything", () => {
  const dir = tmp();
  const files = Array.from({ length: 10 }, (_, i) => `some/long/directory/name/file${i}.ts`);
  mkdirSync(path.join(dir, "some/long/directory/name"), { recursive: true });
  for (const f of files) writeFileSync(path.join(dir, f), "x");
  const s = new Store(dir);
  s.save({ task: "alpha ".repeat(50), files });
  for (const f of files) writeFileSync(path.join(dir, f), "y");
  const text = formatMatch(s.find("alpha")[0], 0);
  assert.match(text, /STALE/);
  for (const line of text.split("\n")) assert.ok(line.length <= FIELD_CAP, `line too long: ${line.length}`);
  assert.equal(s.find("fix").length, 0);
  assert.equal(s.find("").length, 1);
  rmSync(dir, { recursive: true, force: true });
});
