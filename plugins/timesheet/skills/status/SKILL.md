---
description: Show today's tracked time per project, provisional features, and work not yet submitted. Use when the user asks how much time they have tracked or what is pending in their timesheet.
allowed-tools: Bash(node *) PowerShell(node *)
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" status --data "${CLAUDE_PLUGIN_DATA}"`

Show the output above to the user as is, in a code block. Do not add anything else.
