---
description: Add work done outside Claude Code to a project's timesheet - a meeting, a call, a code review. For example - /timesheet:add 1h client call for acme yesterday
argument-hint: "<time> <what> [project] [day]"
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
Add work done outside Claude Code to a project's timesheet. Keep your messages short and ask nothing you can work out.

The user typed: "$ARGUMENTS"

Their timesheet right now (it names this folder's project):

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" status --data "${CLAUDE_PLUGIN_DATA}"`

1. Work out from what they typed:
   - minutes: "1h" → 60, "45m" → 45, "1.5h" → 90.
   - title: at most 8 words, starting with what it was ("Client call about checkout"). If they named a ticket id, put it first in square brackets.
   - description: one sentence, only if they gave details.
   - date: YYYY-MM-DD. No day named means today.
   - project: the one they named. None named: leave `--project` out, so this folder's project is used.
   - type: `feature`, `fix`, `enhancement` or `other` (meetings, calls and reviews are `other`).
2. Run the command below with those values. Leave out the options that do not apply. Put each value in single quotes; write an apostrophe inside a value as `'\''`.

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" add --data "${CLAUDE_PLUGIN_DATA}" --minutes 60 --title '…' --description '…' --project '…' --date 2026-12-04 --type other
```

3. Show the result in one line. If it says the project is not known, use the listed project the user clearly meant; otherwise ask which project, in one line.

If the time or what the work was is missing, ask for it in one line. Several pieces of work in one message: one command each. This command also adds talk that was left out because it matched no project: use its time and say what it was.
