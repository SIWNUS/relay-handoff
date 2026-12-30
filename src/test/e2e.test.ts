import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "cli.js");

test("stdio server: list tools, save, find, stale", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "handoff-e2e-"));
  writeFileSync(path.join(dir, "auth.ts"), "v1");
  const client = new Client({ name: "e2e", version: "0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [cli],
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir } as Record<string, string>,
  }));
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(tools, ["check_role", "draft_skill", "find_handoff", "list_skills", "relay_status", "run_implementation", "run_role", "save_handoff"]);

    const saved = await client.callTool({ name: "save_handoff", arguments: {
      task: "Refresh auth tokens", findings: [{ topic: "cause", text: "expiry not checked" }],
      changes: [{ file: "auth.ts", function: "refresh", line: 3 }], tests: [{ name: "auth", result: "pass" }],
    } });
    const savedText = (saved.content as { text: string }[])[0].text;
    console.log(savedText);
    assert.match(savedText, /1 files hashed/);

    let found = (await client.callTool({ name: "find_handoff", arguments: { query: "auth tokens" } })).content as { text: string }[];
    console.log(found[0].text);
    assert.match(found[0].text, /FRESH/);

    writeFileSync(path.join(dir, "auth.ts"), "v2");
    found = (await client.callTool({ name: "find_handoff", arguments: { query: "auth" } })).content as { text: string }[];
    console.log(found[0].text);
    assert.match(found[0].text, /STALE \(auth\.ts changed\)/);
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("serve --root overrides the project folder", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "handoff root "));
  const env = { ...process.env } as Record<string, string>;
  delete env.CLAUDE_PROJECT_DIR;
  const client = new Client({ name: "e2e", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "serve", "--root", dir], env }));
  try {
    await client.callTool({ name: "save_handoff", arguments: { task: "root check" } });
    assert.ok(existsSync(path.join(dir, ".handoff", "handoffs.json")));
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
