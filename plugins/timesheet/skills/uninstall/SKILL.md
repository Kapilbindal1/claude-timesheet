---
description: Undo the changes Timesheet made to your Claude Code settings (status line, permission rule) and turn tracking off, before you remove the plugin.
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *) mcp__plugin_timesheet_timesheet__google_logout
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" uninstall --data "${CLAUDE_PLUGIN_DATA}"`

1. Show the output above to the user as is, in a code block.
2. Ask once: "Also disconnect your Google account on this computer?" On yes, call `google_logout` and show the result in one line. On no, leave it.
Add nothing else. Do not run the plugin uninstall command yourself.
