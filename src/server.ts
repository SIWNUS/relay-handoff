import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Store, formatMatch } from "./store.js";
import { Skills } from "./skills.js";
import { version } from "./init.js";

export function createServer(store = new Store(), skills = new Skills(store.root)): McpServer {
  const server = new McpServer({ name: "handoff", version: version() });

  server.registerTool("save_handoff", {
    description: "Save or update the handoff for a task. Same task text updates the existing record; findings on the same topic replace older ones. File hashes and git commit are recorded automatically.",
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

  return server;
}

export async function serve(): Promise<void> {
  await createServer().connect(new StdioServerTransport());
}
