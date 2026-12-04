---
description: Show whether timesheet tracking is on, today's tracked time per project, work not yet written to a timesheet, and talk that matched no project. Use when the user asks how much time they have tracked or what is pending.
allowed-tools: Bash(node *) PowerShell(node *)
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" status --data "${CLAUDE_PLUGIN_DATA}"`

Show the output above to the user as is, in a code block. Do not add anything else.
