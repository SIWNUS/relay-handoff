// Permission prompt tool for unattended runs. Stands in for the user on plan acceptance ONLY;
// push, deletion, migrations, config changes and anything else is refused.
import { appendFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

export const decide = (tool, input) =>
  tool === "ExitPlanMode" || (tool === "Agent" && input?.subagent_type === "handoff-implementation");

if (process.argv[2] === "serve") {
  const server = new McpServer({ name: "approver", version: "1" });
  server.registerTool("approve", { inputSchema: { tool_name: z.string(), input: z.record(z.string(), z.any()), tool_use_id: z.string().optional() } },
    async ({ tool_name, input }) => {
      const ok = decide(tool_name, input);
      if (process.env.APPROVAL_LOG) appendFileSync(process.env.APPROVAL_LOG, JSON.stringify({ tool: tool_name, ok }) + "\n");
      const answer = ok ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "not approved in unattended benchmark" };
      return { content: [{ type: "text", text: JSON.stringify(answer) }] };
    });
  await server.connect(new StdioServerTransport());
}
