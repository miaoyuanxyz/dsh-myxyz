---
name: session-handoff
description: Turn a finished conversation into files. A bare "4" writes this conversation's lessons into the workspace experience log; a bare "6" extracts the workflow that actually ran cleanly into a reusable runbook or skill; 收尾 / 交接 / wrap up do the full close-out. Never archive the transcript itself.
---

# Session close-out, experience and workflow capture

Three different jobs share this skill. Pick by what the user typed.

## Trigger

| User input | Job | Result |
|---|---|---|
| The **entire message is `4`** | **Experience** — record what this conversation taught | append to this workspace's `经验库.md` |
| The **entire message is `6`** | **Workflow** — capture what ran cleanly, step by step | a runbook or skill the next session can replay |
| 收尾 / 交接 / 关会话 / 结束这个对话 / wrap up / hand off | **Full close-out** — experience + workflow if earned + handoff note | all of the above plus `交接-*.md` |

Only a message that is *just* the digit counts. `4.`, `第 4 点`, `4 天`, `66` do
not trigger anything. Run immediately; do not ask "do you want me to wrap up?".

`4` and `6` are deliberately different questions. `4` answers *what did I learn*;
`6` answers *how do I do this again*. A session can earn one, both or neither.
Do not invent content for either: if nothing qualifies, say so in one line.

## Experience layering (the rule that matters most)

Experience must stay isolated per workspace. A trap found in folder A must not
pollute folder B.

| Kind of knowledge | Where it goes | Test |
|---|---|---|
| **Method** — how to deploy, how to fetch a cookie, how to reach a server | a global skill (`~/.agents/skills/*/SKILL.md`) | "Would this help in a different project?" |
| **Project facts** — this machine's paths, this endpoint, this account's state | **this workspace's documents** + the handoff note | "Only this folder needs it" |
| **This session's traps** | the handoff note first; promote to a skill only once proven reusable | record first, promote later |

Ask yourself before writing: **if someone read this in a different folder, would it
mislead them?** If yes, it belongs only in this workspace.

**One fact, one home** (prevents two copies drifting apart):

| Content | Its only home |
|---|---|
| Procedures, decision rules, command templates | the matching global skill |
| This session's lessons and traps | the handoff note |
| Accumulated conclusions | this workspace's `经验库.md` |
| Environment facts (IPs, container names, path tables) | this workspace's main document |

If the same thing is written in two places, delete one and leave a pointer.

## Job `4` — experience only

Append to the **top** of this workspace's `经验库.md` with a dated heading
(`## YYYY-MM-DD · topic`).

Only three kinds of entries count:

1. the conclusion of a hard problem, plus a command that can be pasted;
2. something you handled badly and asked the user about — their preference, and
   what to do next time;
3. a mistake you made — what went wrong, how to avoid it.

Plain operation logs, "I did A then B" narration, and to-do lists do not belong
here.

**Writing spec:**

| Item | Rule |
|---|---|
| Position | top of the file, newest first |
| Length | ≤ 5 lines per entry, ≤ 120 characters per line |
| Content | phenomenon → cause → conclusion, plus pasteable commands |
| Merge | a repeated topic is folded into the existing entry, not duplicated |
| Archive | past 60 entries or 60 KB, move the oldest 20 to `经验库-归档.md` and leave one summary line |

Then confirm this workspace's `AGENTS.md` tells a new session to read `经验库.md`
first — that line is the hook that makes the file load automatically on the next
session's first request. Create or fix it if missing.

If nothing this session qualifies, say "本次没有够格的经验" and stop. A short honest
answer beats a padded entry.

## Job `6` — workflow extraction

The question is not "what happened" but "what would make the next run of this
faster and less fragile". Capture a workflow only when the run **actually
completed** — a half-finished attempt is not a workflow, it is an open item.

First decide where it belongs:

| The workflow is… | Put it in |
|---|---|
| useful in any project (a general technique) | a global skill: `~/.agents/skills/<name>/SKILL.md` |
| specific to this workspace's stack or data | this workspace's `AGENTS.md` or a `.dsh/skills/<name>/SKILL.md` |
| one-off, unlikely to recur | nowhere — say so |

Then write it as steps someone can replay cold:

```markdown
## <workflow name>

**When to use:** one sentence describing the trigger.
**Prerequisites:** what must already exist (paths, accounts, services).

1. <step — the exact command or action>
2. <step>
3. <verification: what you check to know it worked>
```

Rules for `6`:

- **Steps must be commands, not intentions.** `run X with --flag Y`, not "set up X".
- **Include the verification step.** A workflow without a way to tell it worked is
  a guess that survived once.
- **Record the dead ends that cost time**, as one line each under a `Pitfalls`
  heading. This is the part future readers need most.
- **Do not copy the conversation.** The transcript is not the workflow.
- If the run succeeded only by accident, say that instead of presenting luck as a
  method.

## Job 收尾 / 交接 — full close-out

Do `4` and, when earned, `6`, then add the handoff note and the state update.

### Step 0: identify the workspace
Run `pwd`. Know which folder you are in and where its main document and ledger live.

### Step 1: experience (as in job `4`)

### Step 2: promote methods to a global skill (optional)
Only when the lesson "holds in any folder". If unsure, leave it in the workspace
log — under-promoting is better than polluting another directory.

### Step 3: record current state
Update the workspace's main document with the current state and any environment
facts. Update ledgers or dedup manifests if the project keeps one. List temporary
files and debug probes that were left behind and say whether they should be kept.

### Step 4: handoff note (≤ 10 lines, experience only)
In the project folder create `交接-<project>-YYYYMMDD.md` with two sections:

```markdown
# Handoff: <project> (YYYY-MM-DD)
## Lessons
## Key paths and commands
```

Only "phenomenon → cause → conclusion/command" and paths. Do **not** write goals,
completed work or to-do lists — this is a lessons file, not a status report.

### Step 5: closing message
Give exactly four things:

1. the files you wrote, as clickable paths;
2. 3–5 lines of conclusions that survive the conversation;
3. **the next opening line**, ready to copy, e.g.
   > Read `<path>/交接-XXX-20261129.md` and continue with the remaining work.
4. anything unverified or still open, stated plainly.

## Acceptance test

> Tomorrow, a model that never saw this conversation reads only the handoff note,
> the workspace document and the related skill. Can it continue within 30 minutes?

If not, go back and fill the gap.

### Five checks before closing

- [ ] the handoff note is ≤ 10 lines, two sections, no status list
- [ ] every path and command in it exists and can be pasted (spot-check two)
- [ ] the newest experience entry is at the top, ≤ 5 lines, a conclusion not a log
- [ ] any ledger or dedup manifest is updated
- [ ] the reply includes the next opening line and the open items

**Why this works** — the load chain is deterministic:

```
new session, first request
  → DSH injects ~/.agents/AGENTS.md (global rules)
  → DSH injects <workspace>/AGENTS.md (this folder's rules)
  → those rules say "read 经验库.md and the newest 交接-*.md"
  → the previous session's experience is in context automatically
```

So two things must be true when you close: the workspace `AGENTS.md` tells the next
session to read those files, and those files exist and are current.

## Do not

- archive the whole conversation — too long, nobody reads it, it costs tokens
- copy history for the sake of being complete
- narrate "first I did A, then B"
- invent lessons or workflows when there are none
- present a lucky success as a repeatable method
- delete anything the user has not confirmed — record state, do not clean up

## Template

`templates/交接模板.md`