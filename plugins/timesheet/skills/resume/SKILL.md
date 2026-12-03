---
description: Carry on timesheet tracking after /timesheet:pause.
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" resume --data "${CLAUDE_PLUGIN_DATA}"`

Show the output above to the user as is. Add nothing else.
