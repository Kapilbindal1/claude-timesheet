---
description: Stop tracking the current project folder (for example personal or side projects). "/timesheet:ignore undo" tracks it again.
argument-hint: "[undo]"
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" ignore --data "${CLAUDE_PLUGIN_DATA}" $ARGUMENTS`

Show the output above to the user as is. Add nothing else.
