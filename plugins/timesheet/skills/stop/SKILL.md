---
description: Submit pending timesheet work, then turn tracking off.
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *) mcp__plugin_timesheet_timesheet__* Agent
---
First run the timesheet review and submit, following these steps:

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" instructions submit --data "${CLAUDE_PLUGIN_DATA}"`

When the review ends (submitted, nothing to submit, failed, or cancelled by the user), turn tracking off by calling `tracking_off`.

Then tell the user in one line: "Tracking is off. Run /timesheet:start to turn it back on." If entries were not submitted, add that they stay pending.
