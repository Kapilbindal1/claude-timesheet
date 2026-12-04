---
description: Turn on timesheet tracking for every Claude Code session on this computer, or carry on after a pause.
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" start --data "${CLAUDE_PLUGIN_DATA}"`

Show the output above to the user as is, in a code block. Add nothing else.
