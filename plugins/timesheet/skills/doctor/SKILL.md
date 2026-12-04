---
description: Check that the timesheet is working - tracking, hooks, status line, the background run that writes the timesheets, and any logged problems. Also changes the idle gap. Use when the user says the timesheet is not tracking or not being written.
argument-hint: "[idle <minutes>]"
allowed-tools: Bash(node *) PowerShell(node *)
---
The user typed after the command (may be empty): "$ARGUMENTS"

If that text asks to change the idle gap ("idle 15"), run this first with their number and show its output in one line:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" idle 15 --data "${CLAUDE_PLUGIN_DATA}"
```

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" doctor --data "${CLAUDE_PLUGIN_DATA}"`

1. Show the output above to the user as is, in a code block.
2. If any line starts with ✗, end with one short line per problem saying what to do, in plain words. If everything is fine, say so in one line.
Change nothing else yourself; only report.
