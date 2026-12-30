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

## Use Claude Code and Codex together (new, not on npm yet)

Work in the app you like and let relay run parts of a task in the other one. For example: you sit in Codex, Claude Opus plans, and a GPT model makes the change. Each role reads the handoff the last one saved, so it doesn't matter which app it ran in.

1. Install [Claude Code](https://code.claude.com) and Codex, and sign in to each one yourself: `claude auth login`, `codex login`.
2. Add relay to the app you want to work in: `relay-handoff connect codex` or `relay-handoff connect claude`.
3. In your project, see the apps and models, then choose one for each role and turn it on:

```
relay-handoff relay
relay-handoff relay on research=claude/sonnet planning=claude/opus implementation=codex/<model> testing=codex/<model> review=claude/opus claude=plan codex=plan
```

4. Start a new session there. `relay-handoff relay off` turns it off again. The shared memory (`save_handoff`, `find_handoff`) works either way.

To try it from this branch: `npm install && npm run build`, then use `node <this folder>/dist/cli.js` in place of `relay-handoff`.

**How it runs:** relay starts your own installed `claude` or `codex` program in the background. It never sees or stores a login. Settings are in `.handoff/relay.json`.

**Plan or API key:** you choose for each app, and can change it any time, for example `relay-handoff relay claude=key`.

- `plan` uses the account that app is signed in to. API keys in your environment are ignored, so they are never billed by surprise.
- `key` uses `ANTHROPIC_API_KEY` for Claude Code, and `CODEX_API_KEY` or `OPENAI_API_KEY` for Codex. You pay per use. Relay reads the key from your environment and never saves it. If the key is missing, the run stops instead of using your plan. Claude Code runs also get an empty settings folder (`.handoff/claude-key-home`), so your saved login and personal Claude settings are not used.

Codex passes only a few environment variables to MCP servers. To use `claude=key` while working in Codex, name the variable (not the key itself) under `[mcp_servers.handoff]` in `~/.codex/config.toml`: `env_vars = ["ANTHROPIC_API_KEY"]`.

**What a background role may do**

| role | files | commands |
|---|---|---|
| research, planning, review | read only | Codex: read-only sandbox. Claude Code: none |
| testing | told not to edit | Codex: its workspace sandbox. Claude Code: only `testCommands` from `.handoff/relay.json` |
| implementation | edits in the project | same as testing |

Nobody is there to answer a prompt, so anything that would ask is refused. `run_implementation` is a separate tool marked as making changes, so the app you work in can ask you first. In Claude Code the gates always ask if you ran `init`. Test commands run your project's own code, and Codex's workspace sandbox can also write to the temp folder.

**Before you rely on it:** check each provider's terms for automated use of your plan. API keys are the route they recommend for tools like this. Anthropic [doesn't let other developers](https://code.claude.com/docs/en/legal-and-compliance) offer Claude login or route requests through users' plans, and doesn't say whether starting your own signed-in Claude Code this way is fine.

## Commands

| command | does |
|---|---|
| `npx relay-handoff init` | set up this project (safe to re-run; run again after upgrading) |
| `npx relay-handoff stats` | tokens, files, cost and handoff hits for this project's real sessions |
| `npx relay-handoff off` / `on` | switch lead rules and limits off or on for new sessions. Gates keep asking |
| `npx relay-handoff models [agent=model ...]` | see or change agent models |
| `npx relay-handoff skills [show\|install\|reject <name>]` | review drafted skills |
| `npx relay-handoff connect <claude\|codex>` | add relay to that app for all your projects |
| `npx relay-handoff relay [on\|off] [role=app/model ...] [app=plan\|key ...]` | see or change which app and model runs each role, and how it is paid for |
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

The handoff server is a normal MCP server, so other MCP clients can use it: `npx -y relay-handoff serve --root <project>`. `init`, the gates, limits and `stats` are Claude Code only.

## Demo

`npx relay-handoff demo` shows the gates on a temporary folder. It calls no model and costs nothing.

## Development

`npm install`, then `npm test`. The benchmark is in `bench/`: `node bench/run.mjs --verify` checks the graders for free; a real run costs money.

MIT licensed.
