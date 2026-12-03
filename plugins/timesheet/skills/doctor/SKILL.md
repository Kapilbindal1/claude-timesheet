---
description: Check that the timesheet is working - tracking, hooks, status line, Google connection and any logged problems. Use when the user says the timesheet is not tracking, not showing, or not submitting.
allowed-tools: Bash(node *) PowerShell(node *) mcp__plugin_timesheet_timesheet__google_status
---
!`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" doctor --data "${CLAUDE_PLUGIN_DATA}"`

1. Show the output above to the user as is, in a code block.
2. If it says a Google account is linked, call `google_status` and add its result in one line (it checks that Google can really be reached).
3. If any line starts with ✗, or `google_status` reports a problem, end with one short line per problem saying what to do, in plain words. If everything is fine, say so in one line.
Change nothing yourself; only report.
