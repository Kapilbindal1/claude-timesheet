---
description: Change an entry that is already in your Google Sheets timesheet - its time, title or description - or remove it. Say it in plain words.
argument-hint: "<what to change, e.g. yesterday's checkout entry should be 2h>"
disable-model-invocation: true
allowed-tools: mcp__plugin_timesheet_timesheet__*
---
Change an entry already in the user's timesheet. Keep your messages short.

The user typed: "$ARGUMENTS"

1. Call `entries_list` for the days the user means, as `from` and `to` (YYYY-MM-DD). No day named: leave both out (the last 7 days).
2. Find the entry they mean from its project, title and description.
   - Exactly one fits: go on.
   - Several fit, or none: show the entries of those days as a short list (date, project, title, time; never the entry ids) and ask which one, in one line.
   - Nothing was typed after the command: show that list and ask what to change.
3. Call `entry_edit` with the entry's id and the change: `minutes` for a new time ("2h" → 120; "add 30 minutes" → its current time plus 30), `title`, `description`, or `remove: true` ("delete it", "that wasn't work"). Several entries: one call each.
4. Show the result in one line with the link. If sign-in is needed, call `google_login_begin` (show its message), then `google_login_wait`, then try again.

Change only what was asked. Never show entry ids to the user.
