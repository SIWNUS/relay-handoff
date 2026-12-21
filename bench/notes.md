## What this shows

**The tool did not save tokens or money here.** Pass rates were the same in every mode.

- **Normal rules:** no session started an agent, because the tasks are small. The cost is the lead rules, the handoff tools and the calls to look up and save handoffs.
- **Agents forced:** a benchmark-only mode that replaces the "do small tasks yourself" rule with "always delegate". It cost about twice as much and took about three times as long. Each agent starts with an empty context, writes its own cache and re-reads files.

## Read with care

- The forced run was stopped early, so only its completed sessions are compared (the totals below use the same sessions in all modes). Most per-task cells hold one or two runs.
- The project is about 30 small files. **Larger projects and long multi-session work, where reuse should matter, were not measured.**
- "without" always ran first in each pair, so it paid for a cold prompt cache more often. This flatters the tool slightly.
- Forced runs happened later than the other two.
