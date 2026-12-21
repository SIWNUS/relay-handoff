// `relay-handoff demo`: shows the gates on a temporary folder. No model is called.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { init } from "./init.js";

export function demo(): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "relay-demo-"));
  try {
    init(dir);
    const gate = path.join(dir, ".claude", "hooks", "handoff-gate.mjs");
    return ["npm test", "git status", "git push", "rm -rf build", "npx prisma migrate deploy"].map((command) => {
      const r = spawnSync(process.execPath, [gate, "pre"], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }), encoding: "utf8" });
      const why = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason : "runs without asking";
      return `${command.padEnd(28)} ${why}`;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
