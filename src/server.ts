import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Store, formatMatch } from "./store.js";
import { Skills } from "./skills.js";
import { version } from "./init.js";
import { describeRelay, loadRelay, MEMORY_LEAD, Relay, RELAY_LEAD, ROLES, type Role } from "./relay.js";

export function createServer(store = new Store(), skills = new Skills(store.root), relay = new Relay(store)): McpServer {
  let on = false;
  try { on = loadRelay(store.root).orchestration; } catch {} // a broken file is reported by the relay tools
  const server = new McpServer({ name: "handoff", version: version() }, { instructions: on ? RELAY_LEAD : MEMORY_LEAD });

  server.registerTool("save_handoff", {
    description: "Save or update the handoff for a task. Same task text updates the existing record; findings on the same topic replace older ones. File hashes and git commit are recorded automatically.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      task: z.string().min(1).describe("Short task title; the record key"),
      research: z.array(z.string()).optional().describe("Sources consulted (files, URLs, docs)"),
      findings: z.array(z.object({ topic: z.string(), text: z.string() })).optional(),
      plan: z.string().optional(),
      changes: z.array(z.object({
        file: z.string(), function: z.string().optional(), line: z.number().int().optional(), time: z.string().optional(),
      })).optional(),
      tests: z.array(z.object({
        name: z.string(), result: z.enum(["pass", "fail", "skip"]), detail: z.string().optional(),
      })).optional(),
      files: z.array(z.string()).optional().describe("Extra files to hash for staleness"),
    },
  }, async (args) => {
    const h = store.save(args);
    return { content: [{ type: "text", text: `saved ${h.id}: ${h.task} (${Object.keys(h.file_hashes).length} files hashed, commit ${h.git_commit?.slice(0, 8) ?? "none"})` }] };
  });

  server.registerTool("find_handoff", {
    description: "Keyword search over saved handoffs. Returns at most 3 short matches, each marked FRESH or STALE (a tracked file changed since saving). Check this before researching a task.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { query: z.string().describe("Keywords; empty returns the most recent") },
  }, async ({ query }) => {
    const matches = store.find(query);
    const text = matches.length ? matches.map(formatMatch).join("\n\n") : "no handoffs match";
    return { content: [{ type: "text", text }] };
  });

  server.registerTool("list_skills", {
    description: "Project, personal and drafted skills, one short line each. Plugin and built-in skills are not listed.",
    inputSchema: {},
  }, async () => ({ content: [{ type: "text", text: skills.list() }] }));

  server.registerTool("draft_skill", {
    description: "Save a skill draft for the user to review. It is not installed or active until the user installs it.",
    inputSchema: {
      name: z.string(), description: z.string(), when_to_use: z.string().optional(),
      body: z.string().describe("Markdown instructions, no frontmatter, no injected commands"),
    },
  }, async (args) => {
    try {
      skills.draft(args);
      return { content: [{ type: "text", text: `drafted "${args.name}". The user reviews it with: npx relay-handoff skills show ${args.name}` }] };
    } catch (e) {
      return { content: [{ type: "text", text: (e as Error).message }], isError: true };
    }
  });

  const reply = async (work: () => string | Promise<string>) => {
    try {
      return { content: [{ type: "text" as const, text: await work() }] };
    } catch (e) {
      return { content: [{ type: "text" as const, text: (e as Error).message }], isError: true };
    }
  };
  const task = z.string().min(1).describe("Short task title. Use the same one for every role of a task, or pass a handoff id");
  const instructions = z.string().min(1).describe("What this role should do. The handoff record is added automatically");

  server.registerTool("relay_status", {
    description: "Whether orchestration is on, the app and model chosen for each role, and which apps are signed in.",
    inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => reply(() => describeRelay(store.root)));

  server.registerTool("run_role", {
    description: "Run research, planning, testing or review in the app and model the user chose. Needs orchestration on. Edits nothing in the project. May return a job id to pass to check_role.",
    inputSchema: { role: z.enum(ROLES.filter((r) => r !== "implementation") as [Role, ...Role[]]), task, instructions },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, (a) => reply(() => relay.wait(relay.run(a.role, a.task, a.instructions).id)));

  // Its own tool, so apps can ask the user before this one only.
  server.registerTool("run_implementation", {
    description: "Let the app and model the user chose for implementation edit this project's files. Call it only after the user accepted the plan. Needs orchestration on.",
    inputSchema: { task, instructions },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, (a) => reply(() => relay.wait(relay.run("implementation", a.task, a.instructions).id)));

  server.registerTool("check_role", {
    description: "Wait for a role that is still running and return its result.",
    inputSchema: { job: z.string() }, annotations: { readOnlyHint: true, openWorldHint: false },
  }, (a) => reply(() => relay.wait(a.job)));

  return server;
}

export async function serve(): Promise<void> {
  const store = new Store();
  const relay = new Relay(store);
  // When the app closes, its workers must not keep editing or using the plan.
  const quit = () => { relay.stopAll(); process.exit(0); };
  process.stdin.on("end", quit);
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, quit);
  process.on("exit", () => relay.stopAll());
  await createServer(store, undefined, relay).connect(new StdioServerTransport());
}
