---
description: Track the current project in your timesheet again after it was ignored.
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" unignore --data "${CLAUDE_PLUGIN_DATA}"`

Show the output above to the user as is. Add nothing else.
