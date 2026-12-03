---
description: Review tracked work, group it into features, and submit confirmed entries to your Google Sheets timesheets (one file per month, with a Summary and a tab per project).
argument-hint: "[today | yesterday | a date or range]"
disable-model-invocation: true
allowed-tools: mcp__plugin_timesheet_timesheet__* Agent
---
Run the timesheet review. Keep your own messages short; the table carries the information.

The user typed this after the command (may be empty): "$ARGUMENTS"

1. Call `review_start`. If the text above names days ("today", "yesterday", "Monday", "this week", "1 to 3 Dec"), pass them as `from` and `to` (YYYY-MM-DD, the same date twice for one day), so only those days are reviewed; otherwise pass neither and everything pending is reviewed. If the result says other days stay pending, tell the user in one line. If it says nothing was changed because an unfinished review has changes on other days, ask the user which they want, in one short question, and call `review_start` again as the result describes. If it says there is nothing to submit, tell the user in one line and stop. If it says it continued an unfinished review, tell the user in one line that their earlier changes are kept (they can say "start over" to begin again: then call `review_start` with `fresh: true` and carry on from step 2). If it also says nothing new needs grouping, skip step 2.
2. Launch the `timesheet:feature-classifier` agent with the Agent tool. Prompt: "Classify the pending timesheet work." Pass no other data: it reads the work itself. Run it in the foreground and wait for it to finish before going on; say nothing to the user while it runs, and do not show its reply. If the agent fails, carry on: the table falls back to one row per session.
3. Call `review_table` and show the result exactly as returned. Below it, add one line: "Tell me any changes (change a time, rename, edit a description, merge, split, move, drop, undo), or say **submit**." If the table starts with new projects, make that line start with: "Are the project names right?" If the table has a "Looks like part of another project" section, or ends with questions (parallel sessions, days with no work, days off not set, work on a day off, rows that look personal), ask them in the same message, in one short line each.
4. For each change the user asks for, call `review_edit` and show the returned text and table exactly as is. When the user asks for several changes in one message, or one change that covers several rows ("drop everything from Sunday", "merge all the small ones into row 2", "move all of shop-web to Acme"), send them in one call as `edits: [...]`; row numbers always mean the table the user just saw. Translate plain language into actions, for example:
   - "make 2 one hour" → `set_time` row 2, minutes 60
   - "merge 3 into 1" → `merge` rows [1, 3]
   - "drop 4", "rename 2 to …", "undo"
   - "move 5 to petlr" → `move`. If the result says the moved row is small and names a related row of that project and day, and the two are clearly the same work, merge it in right away and say so in one line; otherwise leave it.
   - "yes" to "Looks like part of another project" → `join` (all). "yes, but keep row 4 apart" → `join` with the other rows, or `keep_apart` row 4 then `join`, in one `edits` list. "no" → `keep_apart`. After a project is joined, its later work goes there automatically.
   - Rows that look personal: "drop them" → `drop` each in one `edits` list; "keep them" → `keep`. These must be answered before a submit (see step 5).
   - Questions about a row ("why is row 3 two hours?", "what's in 5?", "is row 2 the login work?") → call `review_row` for it and answer in one or two lines from its pieces and times. Change nothing unless the user then asks.
   - "merge 3 and 5" when they are in different projects: ask which project the work belongs to, then `move` and `merge` in one `edits` list.
   - "call shop-web Acme Storefront", "the project should be Acme" → `rename_project` with project = its current name, name = the new name. Renaming a project that already has a tab renames the tab on submit. Places with the same name are one project and share one tab; to keep one apart ("the /Users/me/web folder is a different project"), use `rename_project` with project = that place as shown under "Found in", and the new name.
   - Days off ("Saturday and Sunday are off", "only Sundays", "I work every day") → `set_days_off` with the day names (empty list for every day), then show the returned table. Ask only when the table says they are not set; they are saved for later reviews. If the user wants to change them later, use the same tool.
   - Work on a day off: "keep it" → no change. "move 6 to Friday" or "put the weekend work on Friday" → `move_date` for each row, with the date of that Friday (the one just before the row's date unless the user says otherwise), as YYYY-MM-DD. Words like a weekday or a date mean `move_date`; a project name means `move`.
   - Parallel sessions (the table says a day would log more than its clock time): "keep it" → `keep` with that date. "log 7h", "use the clock time" → `scale_day` with the date and the total in minutes; the rows share it by their size. The user can still set single rows with `set_time` afterwards.
   - Days with no work: "3 Dec was leave", "the 25th is a holiday (Christmas)", "just no Claude work" → `set_day_labels` with kind holiday, leave or none, and a short note if given. Upcoming holidays can be added the same way.
   - Work done outside Claude Code: "add 1h client call for Acme yesterday" → `add` with project, date (YYYY-MM-DD), minutes, a short title, and a one-sentence description if the user gave details. Meetings, calls and research belong to the project they were for.
   - Never create a project on your own. If `move` or `add` names a project that doesn't exist, the tool says so: ask the user "X isn't a project yet. Create it?" and only on yes repeat the edit with `new_project: true`.
   - "split 1" → call `review_row` for row 1, decide a sensible split by topic from the pieces, apply it with `split`, then show the table and say in one line how you split it.
   - Changing work already submitted ("yesterday's entry was wrong"): it is no longer in this review. Tell the user to edit or delete that row directly in their Google Sheet (give the month's link if you have it); the timesheet never overwrites rows already there and the Summary updates itself.
   If a request is ambiguous, ask one short question instead of guessing. If a tool returns an error, tell the user the message in plain words.
5. Submitting needs a clear yes from the user for the table they last saw.
   - "submit" (or "yes submit", "send it") said after seeing the current table is that yes: go to step 6 without asking again.
   - Unclear words ("done", "looks good", "ok"), or "submit" in the same message as changes ("fix 4 and submit"): apply the changes, show the table, then ask once: "Submit these rows to your timesheets?" and wait for a yes.
   - If the table had new projects and the user never mentioned their names, always ask first: "Submit these rows, with the project names as shown?"
   - Two questions must be answered before a submit: days off not set, and rows that look personal (the timesheet is read by other people, so a personal row never goes in on silence). If either is open, ask it again in one line instead of submitting.
   - The table's other questions (another project, parallel sessions, days with no work, work on a day off) do not block a submit: unanswered means things stay as shown.
6. On a yes: call `review_submit` and show its result briefly, including the links it returns (each month's timesheet and the Timesheets folder).
   - If it says sign-in is needed, call `google_login_begin` (show its message), then `google_login_wait`, then `review_submit` again. Edits made in the review are kept.
   - If Google can't be reached, say so plainly: nothing is lost, entries stay pending, and they can run `/timesheet:submit` later.

If the user cancels or leaves at any point, tell them in one line that nothing was submitted, all entries stay pending, and their changes are kept for the next `/timesheet:submit`.
