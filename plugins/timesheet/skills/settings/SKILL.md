---
description: Show or change timesheet settings - the idle gap (minutes of pause that still count as work) and your usual days off.
argument-hint: "[idle <minutes> | days-off <days>]"
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" settings --data "${CLAUDE_PLUGIN_DATA}" $ARGUMENTS`

Show the output above to the user as is, in a code block. Add nothing else.
