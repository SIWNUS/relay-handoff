// Subagent definitions written by `init` to .claude/agents/.
export const SERVER = "handoff";
export const FIND = `mcp__${SERVER}__find_handoff`;
export const SAVE = `mcp__${SERVER}__save_handoff`;
export const LIST = `mcp__${SERVER}__list_skills`;
export const DRAFT = `mcp__${SERVER}__draft_skill`;

interface Agent { name: string; description: string; tools: string[]; omitClaudeMd?: boolean; job: string; save: string; extra?: string }

const AGENTS: Agent[] = [
  { name: "research", omitClaudeMd: true, tools: ["Read", "Grep", "Glob", "WebSearch", "WebFetch", FIND, SAVE],
    description: "Finds where and why in the code or docs before a non-trivial change. Read-only on source.",
    job: "Answer the question. Read only the files you need. Skip .claude/, .handoff/, .mcp.json and .git/ unless the task is about them.", extra: "skill gap: <repeatable procedure no skill covers, or none>\n", save: "Save findings (one per topic) with save_handoff, listing every file you relied on in `files`." },
  { name: "planning", tools: ["Read", "Grep", "Glob", FIND, SAVE],
    description: "Turns research findings into a short implementation plan for multi-file work.",
    job: "Write the smallest plan that does the task: files, functions, how to verify.", save: "Save the plan with save_handoff, listing the files it touches in `files`." },
  { name: "implementation", tools: ["Read", "Grep", "Glob", "Edit", "Write", "Bash", "PowerShell", FIND, SAVE],
    description: "Makes the code changes for an agreed plan.",
    job: "Follow the plan in the handoff. Change nothing outside it.", save: "Save changes (file, function, line) with save_handoff." },
  { name: "testing", omitClaudeMd: true, tools: ["Read", "Grep", "Glob", "Bash", "PowerShell", FIND, SAVE],
    description: "Runs the tests or checks for a change and reports failures. Does not fix them.",
    job: "Run the relevant tests. Never edit files to make them pass.", save: "Save test results with save_handoff." },
  { name: "review", tools: ["Read", "Grep", "Glob", FIND],
    description: "Read-only review of a change for bugs and missed requirements.",
    job: "Review the changed files listed in the handoff. Report real problems only, with file and line.", save: "You are read-only and save nothing." },
  { name: "skills", tools: ["Read", "Grep", "Glob", FIND, SAVE, LIST, DRAFT],
    description: "Drafts a skill for a repeatable procedure found in research. Never installs.",
    job: "Call list_skills; if one already covers the gap, stop. Otherwise draft at most 2 short skills with draft_skill, using only facts from the handoff or files you read. Don't repeat CLAUDE.md.",
    save: "Save one finding per draft (topic: skill <name>) with save_handoff." },
];

export function agentFiles(): { file: string; text: string }[] {
  return AGENTS.map((a) => ({
    file: `handoff-${a.name}.md`,
    text: `---
name: handoff-${a.name}
description: ${a.description}
tools: ${a.tools.join(", ")}
model: inherit
maxTurns: 30
${a.omitClaudeMd ? "omitClaudeMd: true\n" : ""}---

You are the ${a.name} agent.
1. First call find_handoff with keywords from the task. Reuse what is FRESH; re-check only what is STALE.
2. ${a.job}
3. ${a.save}

Reply in at most 8 lines, no code dumps or transcripts:
handoff: <id or none>
result: <what you found or did>
files: <project-relative paths>
open: <problems or "none">
${a.extra ?? ""}`,
  }));
}
