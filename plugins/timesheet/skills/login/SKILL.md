---
description: Connect (or reconnect) your Google account for timesheet submissions.
disable-model-invocation: true
allowed-tools: mcp__plugin_timesheet_timesheet__*
---
1. Call `google_login_begin` and show its message to the user.
2. Call `google_login_wait` and show the result in one line.
If it fails, show the reason in plain words and say they can run `/timesheet:login` again.
