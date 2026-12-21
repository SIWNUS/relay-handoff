# relay-handoff

A layer for [Claude Code](https://code.claude.com) that remembers work between sessions, asks you before risky actions, stops runaway tasks and can split larger work between agents.

```
npx relay-handoff init
```

Run it in your project. It asks which model each of the six agents should use, then start a **new** Claude Code session and accept the folder trust prompt.

## Read this first: it can cost more

In our benchmark, on small tasks in a small project, sessions with the tool used **more** tokens and money than without it, and using agents cost more again. Pass rates were the same. See [BENCHMARK.md](BENCHMARK.md). We have not yet shown a saving. Measure your own use with `stats` and keep it only if it earns its place.

## What you get

- **Memory:** `save_handoff` and `find_handoff` record research, plans, changes and test results, and mark them STALE when a tracked file changes.
- **Gates:** you are asked before plan acceptance, `git push`, deletions, database migrations, and changes to Claude Code or handoff settings. Edits are logged.
- **Limits:** 200,000 tokens per task, 2 retries, stop after 15 tool calls without progress. Change them in `.handoff/config.json`.
- **Agents:** research, planning, implementation, testing, review (read-only) and skills. The team lead is your own session.
- **Skills:** drafts wait in `.handoff/skills/` until you install them.

## Commands

| command | does |
|---|---|
| `npx relay-handoff init` | set up this project (safe to re-run; run again after upgrading) |
| `npx relay-handoff stats` | tokens, files, cost and handoff hits for this project's real sessions |
| `npx relay-handoff off` / `on` | switch lead rules and limits off or on for new sessions. Gates keep asking |
| `npx relay-handoff models [agent=model ...]` | see or change agent models |
| `npx relay-handoff skills [show\|install\|reject <name>]` | review drafted skills |
| `npx relay-handoff uninstall [--purge]` | remove it; `--purge` also deletes saved handoffs |

## Measuring your own use

`stats` reads Claude Code's local transcripts and groups this project's sessions into **on**, **off** and **before install**. Nothing is sent anywhere. They are different tasks, so this is an indication, not a controlled test. To compare more fairly, alternate `on` and `off` for similar work over several days.

Off is close to, but not the same as, not installed: agent descriptions, tool names and the gates are still there.

## What `init` writes

- `.claude/settings.local.json` (hooks, two-way merge: your other settings stay)
- `.claude/hooks/handoff-*.mjs`, `.claude/agents/handoff-*.md`
- `.mcp.json` (adds one `handoff` server, started with `npx`, pinned to this version)
- `.handoff/` (your data; ignores itself in git)

New files are listed in `.git/info/exclude`, so they are not committed. If your `.mcp.json` is already tracked, `init` warns you. **On a work repository, check your employer's policy first.**

## Limits of the tool

- The gates match command text. Scripts, aliases and unusual shell forms can get past them. They are a safety net, not a security boundary.
- Token counts come from the transcript and lag by about one response.
- Plugin and built-in skills are not checked when drafting.
- Managed settings such as `allowManagedHooksOnly` will stop the hooks from running.
- The first start downloads the package with `npx`.
- Tested on Windows 11 with Claude Code 2.1.353 and Node 24. Not yet tested on macOS or Linux.

The handoff server is a normal MCP server, so other MCP clients can use it: `npx -y relay-handoff serve --root <project>`. Everything else is Claude Code only.

## Demo

`npx relay-handoff demo` shows the gates on a temporary folder. It calls no model and costs nothing.

## Development

`npm install`, then `npm test`. The benchmark is in `bench/`: `node bench/run.mjs --verify` checks the graders for free; a real run costs money.

MIT licensed.
