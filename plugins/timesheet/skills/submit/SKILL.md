---
description: Review tracked work, group it into features, and submit confirmed entries to your Google Sheets timesheets (one file per month, with a Summary and a tab per project).
disable-model-invocation: true
allowed-tools: mcp__plugin_timesheet_timesheet__* Agent
---
Run the timesheet review. Keep your own messages short; the table carries the information.

1. Call `review_start`. If it says there is nothing to submit, tell the user in one line and stop.
2. Launch the `timesheet:feature-classifier` agent with the Agent tool. Prompt: "Classify the pending timesheet work." Pass no other data: it reads the work itself. Run it in the foreground and wait for it to finish before going on; say nothing to the user while it runs, and do not show its reply. If the agent fails, carry on: the table falls back to one row per session.
3. Call `review_table` and show the result exactly as returned. Below it, add one line: "Tell me any changes (change a time, rename, edit a description, merge, split, move, drop, undo), or say **submit**." If the table starts with new projects, make that line start with: "Are the project names right?" If the table ends with questions (days with no work, days off not set, work on a day off), ask them in the same message, in one short line each.
4. For each change the user asks for, call `review_edit` and show the returned table exactly as is. Translate plain language into actions, for example:
   - "make 2 one hour" → `set_time` row 2, minutes 60
   - "merge 3 into 1" → `merge` rows [1, 3]
   - "drop 4", "rename 2 to …", "move 5 to petlr", "undo"
   - "call shop-web Acme Storefront", "the project should be Acme" → `rename_project` with project = its current name, name = the new name. Renaming a project that already has a tab renames the tab on submit. Places with the same name are one project and share one tab; to keep one apart ("the /Users/me/web folder is a different project"), use `rename_project` with project = that place as shown under "Found in", and the new name.
   - Days off ("Saturday and Sunday are off", "only Sundays", "I work every day") → `set_days_off` with the day names (empty list for every day), then show the returned table. Ask only when the table says they are not set; they are saved for later reviews. If the user wants to change them later, use the same tool.
   - Work on a day off: "keep it" → no change. "move 6 to Friday" or "put the weekend work on Friday" → `move_date` for each row, with the date of that Friday (the one just before the row's date unless the user says otherwise), as YYYY-MM-DD. Words like a weekday or a date mean `move_date`; a project name means `move`.
   - Days with no work: "3 Dec was leave", "the 25th is a holiday (Christmas)", "just no Claude work" → `set_day_labels` with kind holiday, leave or none, and a short note if given. Upcoming holidays can be added the same way.
   - Work done outside Claude Code: "add 1h client call for Acme yesterday" → `add` with project, date (YYYY-MM-DD), minutes, a short title, and a one-sentence description if the user gave details. Meetings, calls and research belong to the project they were for.
   - Never create a project on your own. If `move` or `add` names a project that doesn't exist, the tool says so: ask the user "X isn't a project yet. Create it?" and only on yes repeat the edit with `new_project: true`.
   - "split 1" → call `review_row` for row 1, decide a sensible split by topic from the pieces, apply it with `split`, then show the table and say in one line how you split it.
   If a request is ambiguous, ask one short question instead of guessing. If a tool returns an error, tell the user the message in plain words.
5. When the user says submit (or done, looks good), ask once: "Submit these rows to your timesheets?" and wait for a yes. If the table had new projects and the user never mentioned their names, ask instead: "Submit these rows, with the project names as shown?"
6. On yes: call `review_submit` and show its result briefly, including the links it returns (each month's timesheet and the Timesheets folder).
   - If it says sign-in is needed, call `google_login_begin` (show its message), then `google_login_wait`, then `review_submit` again. Edits made in the review are kept.
   - If Google can't be reached, say so plainly: nothing is lost, entries stay pending, and they can run `/timesheet:submit` later.

If the user cancels at any point, tell them in one line that nothing was submitted and all entries stay pending.
