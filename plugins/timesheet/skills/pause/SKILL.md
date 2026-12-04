---
description: Pause timesheet tracking for a while, for example during a break or personal work. Nothing is recorded until it ends or you run /timesheet:start.
argument-hint: "[30m | 2h]"
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" pause --data "${CLAUDE_PLUGIN_DATA}" $ARGUMENTS`

Show the output above to the user as is. Add nothing else.
