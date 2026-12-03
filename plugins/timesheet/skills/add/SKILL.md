---
description: Add work done outside Claude Code to your timesheet - a meeting, a call, a code review. For example - /timesheet:add 1h client call for acme yesterday
argument-hint: "<time> <what> [project] [day]"
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *) mcp__plugin_timesheet_timesheet__*
---
Add work done outside Claude Code straight to the user's timesheet. Keep your messages short and ask nothing you can work out.

The user typed: "$ARGUMENTS"

Their timesheet right now (it names this folder's project):

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" status --data "${CLAUDE_PLUGIN_DATA}"`

1. Work out from what they typed:
   - `minutes`: "1h" → 60, "45m" → 45, "1.5h" → 90.
   - `title`: at most 8 words, starting with what it was ("Client call about checkout"). If they named a ticket id, put it first in square brackets.
   - `description`: one sentence, only if they gave details.
   - `date`: YYYY-MM-DD. No day named means today.
   - `project`: the one they named. None named: this folder's project from the status above.
2. Call `entry_add`. If it says the project is not in the timesheet: use the listed project the user clearly meant; pass `new_project: true` only if they clearly named a new one; otherwise ask which project, in one line.
3. Show the result in one line with the link. If sign-in is needed, call `google_login_begin` (show its message), then `google_login_wait`, then try again.

If the time or what the work was is missing, ask for it in one line. Several pieces of work in one message: one `entry_add` each.
