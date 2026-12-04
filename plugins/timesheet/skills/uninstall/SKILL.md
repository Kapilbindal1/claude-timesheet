---
description: Undo the changes Timesheet made to your Claude Code settings (the status line) and turn tracking off, before you remove the plugin.
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" uninstall --data "${CLAUDE_PLUGIN_DATA}"`

Show the output above to the user as is, in a code block. Add nothing else. Do not run the plugin uninstall command yourself.
