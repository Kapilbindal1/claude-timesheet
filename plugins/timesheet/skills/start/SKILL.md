---
description: Turn on timesheet tracking for every Claude Code session on this computer.
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *) mcp__plugin_timesheet_timesheet__*
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" start --data "${CLAUDE_PLUGIN_DATA}"`

1. Show the output above to the user as is, in a code block.
2. Call `google_status`.
   - If Google is connected, show the Timesheets folder link in one line. Done.
   - If not: say "Next, connect your Google account so your timesheets can go into your own Google Drive." Call `google_login_begin`, show its message, then call `google_login_wait`. Show the result in one line. If sign-in fails or times out, say tracking is still on and they can run `/timesheet:login` any time.
Add nothing else.
