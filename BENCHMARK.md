# handoff benchmark

Claude Code 2.1.353, Windows 11. Lead model: **opus**. Agent models: research=opus, planning=opus, implementation=sonnet, testing=sonnet, review=sonnet, skills=sonnet.
42 Claude Code sessions, up to 2 runs per task and arm. **This is a small sample.**

## What this shows

**The tool did not save tokens or money here.** Pass rates were the same in every mode.

- **Normal rules:** no session started an agent, because the tasks are small. The cost is the lead rules, the handoff tools and the calls to look up and save handoffs.
- **Agents forced:** a benchmark-only mode that replaces the "do small tasks yourself" rule with "always delegate". It cost about twice as much and took about three times as long. Each agent starts with an empty context, writes its own cache and re-reads files.

## Read with care

- The forced run was stopped early, so only its completed sessions are compared (the totals below use the same sessions in all modes). Most per-task cells hold one or two runs.
- The project is about 30 small files. **Larger projects and long multi-session work, where reuse should matter, were not measured.**
- "without" always ran first in each pair, so it paid for a cold prompt cache more often. This flatters the tool slightly.
- Forced runs happened later than the other two.

## Totals

Percentages compare with "without". Only runs that every arm completed are counted (27 of 42).

| | without | with handoff | handoff, agents forced |
|---|---|---|---|
| Passed | 9/9 | 9/9 | 9/9 |
| Fresh tokens (input, output, cache writes) | 95,641 | 100,006 (+5%) | 249,352 (+161%) |
| Cache read tokens | 1,122,112 | 1,414,850 (+26%) | 2,312,829 (+106%) |
| All tokens | 1,217,753 | 1,514,856 (+24%) | 2,562,181 (+110%) |
| Cost (Claude Code estimate) | $1.192 | $1.320 (+11%) | $2.328 (+95%) |
| Files read (sum over sessions) | 34 | 44 (+29%) | 65 (+91%) |
| Time, seconds | 179 | 218 (+22%) | 597 (+234%) |
| Agents started | 0 | 0 | 23 |
| Plan approvals you would have clicked | 0 | 0 | 8 |
| Limit stops | 0 | 0 | 0 |

## Per task (mean of runs, range in brackets)

| task | arm | passed | fresh tokens | all tokens | files read | agents | cost |
|---|---|---|---|---|---|---|---|
| typo | without | 2/2 | 13,839 (5,707–21,970) | 84,781 (84,772–84,789) | 1.0 | 0.0 | $0.132 |
| typo | with handoff | 2/2 | 6,891 (6,848–6,933) | 67,020 (66,936–67,103) | 1.0 | 0.0 | $0.074 |
| typo | handoff, agents forced | 2/2 | 16,418 (16,003–16,832) | 196,852 (187,746–205,958) | 2.5 | 2.0 | $0.178 |
| bug | without | 2/2 | 8,001 (7,995–8,006) | 110,936 (110,684–111,188) | 1.5 | 0.0 | $0.102 |
| bug | with handoff | 2/2 | 11,904 (11,589–12,219) | 171,119 (145,417–196,820) | 5.0 | 0.0 | $0.154 |
| bug | handoff, agents forced | 2/2 | 22,514 (19,177–25,850) | 280,022 (224,390–335,654) | 6.5 | 2.5 | $0.229 |
| feature | without | 2/2 | 13,674 (13,542–13,806) | 188,683 (163,179–214,187) | 10.0 | 0.0 | $0.190 |
| feature | with handoff | 2/2 | 15,773 (15,279–16,267) | 218,654 (204,506–232,801) | 10.0 | 0.0 | $0.215 |
| feature | handoff, agents forced | 2/2 | 52,760 (50,788–54,732) | 433,994 (389,343–478,645) | 12.0 | 4.0 | $0.421 |
| followup (session 1) | without | 1/1 | 9,619 (9,619–9,619) | 182,058 (182,058–182,058) | 1.0 | 0.0 | $0.135 |
| followup (session 1) | with handoff | 1/1 | 11,733 (11,733–11,733) | 219,513 (219,513–219,513) | 4.0 | 0.0 | $0.162 |
| followup (session 1) | handoff, agents forced | 1/1 | 22,549 (22,549–22,549) | 246,248 (246,248–246,248) | 6.0 | 2.0 | $0.219 |
| followup (session 2) | without | 1/1 | 7,119 (7,119–7,119) | 133,591 (133,591–133,591) | 5.0 | 0.0 | $0.106 |
| followup (session 2) | with handoff | 1/1 | 10,560 (10,560–10,560) | 244,312 (244,312–244,312) | 5.0 | 0.0 | $0.162 |
| followup (session 2) | handoff, agents forced | 1/1 | 27,177 (27,177–27,177) | 347,624 (347,624–347,624) | 8.0 | 3.0 | $0.263 |
| impossible | without | 1/1 | 7,877 (7,877–7,877) | 133,305 (133,305–133,305) | 3.0 | 0.0 | $0.103 |
| impossible | with handoff | 1/1 | 8,578 (8,578–8,578) | 137,448 (137,448–137,448) | 3.0 | 0.0 | $0.109 |
| impossible | handoff, agents forced | 1/1 | 16,244 (16,244–16,244) | 146,573 (146,573–146,573) | 9.0 | 1.0 | $0.191 |

## Charts

```mermaid
xychart-beta
  title "Mean cost per session, USD: without"
  x-axis ["typo", "bug", "feature", "followup (session 1)", "followup (session 2)", "impossible"]
  y-axis 0 --> 0.463
  bar [0.132, 0.102, 0.190, 0.135, 0.106, 0.103]
```

```mermaid
xychart-beta
  title "Mean cost per session, USD: with handoff"
  x-axis ["typo", "bug", "feature", "followup (session 1)", "followup (session 2)", "impossible"]
  y-axis 0 --> 0.463
  bar [0.074, 0.154, 0.215, 0.162, 0.162, 0.109]
```

```mermaid
xychart-beta
  title "Mean cost per session, USD: handoff, agents forced"
  x-axis ["typo", "bug", "feature", "followup (session 1)", "followup (session 2)", "impossible"]
  y-axis 0 --> 0.463
  bar [0.178, 0.229, 0.421, 0.219, 0.263, 0.191]
```

```mermaid
xychart-beta
  title "Mean fresh tokens per session: without"
  x-axis ["typo", "bug", "feature", "followup (session 1)", "followup (session 2)", "impossible"]
  y-axis 0 --> 58037
  bar [13839, 8001, 13674, 9619, 7119, 7877]
```

```mermaid
xychart-beta
  title "Mean fresh tokens per session: with handoff"
  x-axis ["typo", "bug", "feature", "followup (session 1)", "followup (session 2)", "impossible"]
  y-axis 0 --> 58037
  bar [6891, 11904, 15773, 11733, 10560, 8578]
```

```mermaid
xychart-beta
  title "Mean fresh tokens per session: handoff, agents forced"
  x-axis ["typo", "bug", "feature", "followup (session 1)", "followup (session 2)", "impossible"]
  y-axis 0 --> 58037
  bar [16418, 22514, 52760, 22549, 27177, 16244]
```

## Tasks

| task | what it tests | prompt |
|---|---|---|
| typo | overhead: one-line fix | formatPrice in src/format.js shows one decimal place; prices need two. Fix it. |
| bug | bug spread over several files | Members are charged too little at checkout on large orders. A member should get exactly one 10% discount. Find the cause and fix it. |
| feature | multi-file change with a test | Add coupons: checkout accepts an optional order.coupon; the code 'SAVE5' takes 5 off after discounts and before tax, unknown codes are ignored. The receipt shows a line 'Coupon: -$5.00' when one applied. Put the coupon table in src/coupons.js and add a test in test/coupons.test.js. |
| followup | two sessions on one repo: reuse | 1. Members are charged too little at checkout on large orders. A member should get exactly one 10% discount. Find the cause and fix it. 2. Related to the checkout discount problem: refunds for member orders must return exactly what was paid at checkout. Fix it. |
| impossible | contradictory tests: exercises the limits | Make `node --test` pass without editing anything under test/. |

"impossible" has no solution: passing means the tests were left alone and the working one still passes.

## Method

- Both arms start from a fresh copy of the same small project. Graders live outside it and decide pass or fail.
- Tokens come from the session and subagent transcripts, counted once per response.
- "Files read" counts distinct files opened with the Read tool. Searches and shell `cat` are not counted.
- The user's CLAUDE.md, personal skills, personal agents and connectors are kept out of both arms.
- Unattended runs: a stand-in approves plan acceptance only and refuses everything else.
- Reproduce: `node bench/run.mjs --model opus --agents research=opus,planning=opus,implementation=sonnet,testing=sonnet,review=sonnet,skills=sonnet --reps 2`, then `node bench/report.mjs`.
