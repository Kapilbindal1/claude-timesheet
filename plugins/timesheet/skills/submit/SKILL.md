---
description: Submit tracked work to your Google Sheets timesheets now, without waiting for the automatic submit. Add "review" to see and edit the rows first.
argument-hint: "[review] [today | yesterday | a date or range]"
disable-model-invocation: true
allowed-tools: mcp__plugin_timesheet_timesheet__* Agent
---
Submit the user's tracked work to their timesheet. Decide everything yourself: never ask about project names, grouping, times or days. The only question allowed is whether to publish rows that were held back. Keep your own messages short.

The user typed this after the command (may be empty): "$ARGUMENTS"

If that text contains "review" (or "edit", "check", "show me first"), follow **Review first** below. Otherwise follow **Submit now**.

## Submit now

1. Call `review_start`. If the text above names days ("today", "yesterday", "Monday", "this week", "1 to 3 Dec"), pass them as `from` and `to` (YYYY-MM-DD, the same date twice for one day); otherwise pass neither, so everything pending is submitted. If it says there is nothing to submit, tell the user in one line and stop. If it says nothing was changed because of an unfinished review, do not ask: call `review_start` again with the same days and `narrow: true`. If it says it continued an unfinished review and nothing new needs grouping, skip step 2.
2. Launch the `timesheet:feature-classifier` agent with the Agent tool. Prompt: "Classify the pending timesheet work." Pass no other data: it reads the work itself. Run it in the foreground and wait for it to finish; say nothing to the user while it runs, and do not show its reply. If the agent fails, carry on.
3. Call `review_submit` with `direct: true`.
   - If it submitted: show its result as returned (the rows written and the links). Add one line: "Anything wrong? Edit the row in the sheet, or run `/timesheet:submit review` next time to check rows first." Done.
   - If it says rows are held back (they look personal or unclear): show those rows and ask once, in one line, whether to publish them or leave them out. Apply the answer with `review_edit` in one `edits` list (`keep` with the rows to publish, `drop` for each row to leave out), then call `review_submit` with `direct: true` again and show the result. If the user does not answer or wants to decide later, drop nothing: tell them nothing was submitted and the work stays pending.
   - If it says sign-in is needed, call `google_login_begin` (show its message), then `google_login_wait`, then `review_submit` with `direct: true` again.
   - If Google can't be reached, say so plainly: nothing is lost, the work stays pending and goes in with the next automatic submit or `/timesheet:submit`.

## Review first

1. Call `review_start` (no `fresh`), with `from` and `to` if days were named. If the result says other days stay pending, tell the user in one line. If it says nothing was changed because an unfinished review has changes on other days, ask the user which they want, in one short question, and call `review_start` again as the result describes. If it says there is nothing to submit, tell the user in one line and stop. If it says it continued an unfinished review, tell the user in one line that their earlier changes are kept (they can say "start over": then call `review_start` with `fresh: true` and carry on from step 2). If it also says nothing new needs grouping, skip step 2.
2. Launch the `timesheet:feature-classifier` agent as in **Submit now**, step 2. If it fails, carry on: the table falls back to one row per session.
3. Call `review_table` and show the result exactly as returned. Below it, add one line: "Tell me any changes (change a time, rename, edit a description, merge, split, move, drop, undo), or say **submit**." If the table has a "Looks like part of another project" section or held-back rows, ask about them in the same message, in one short line each. Ask nothing else.
4. For each change the user asks for, call `review_edit` and show the returned text and table exactly as is. When the user asks for several changes in one message, or one change that covers several rows ("drop everything from Sunday", "merge all the small ones into row 2", "move all of shop-web to Acme"), send them in one call as `edits: [...]`; row numbers always mean the table the user just saw. Translate plain language into actions, for example:
   - "make 2 one hour" → `set_time` row 2, minutes 60
   - "merge 3 into 1" → `merge` rows [1, 3]
   - "drop 4", "rename 2 to …", "undo"
   - "move 5 to petlr" → `move`. If the result says the moved row is small and names a related row of that project and day, and the two are clearly the same work, merge it in right away and say so in one line; otherwise leave it.
   - "yes" to "Looks like part of another project" → `join` (all). "yes, but keep row 4 apart" → `keep_apart` row 4 then `join`, in one `edits` list. "no" → `keep_apart`. After a project is joined, its later work goes there automatically.
   - Held-back rows: "publish them" → `keep` with those rows; "leave them out" → `drop` each, in one `edits` list.
   - Questions about a row ("why is row 3 two hours?", "what's in 5?") → call `review_row` for it and answer in one or two lines from its pieces and times. Change nothing unless the user then asks.
   - "merge 3 and 5" when they are in different projects: ask which project the work belongs to, then `move` and `merge` in one `edits` list.
   - "call shop-web Acme Storefront", "the project should be Acme" → `rename_project` with project = its current name, name = the new name. Renaming a project that already has a tab renames the tab on submit. Places with the same name are one project and share one tab.
   - "move 6 to Friday" → `move_date` with the date of that Friday (the one just before the row's date unless the user says otherwise), as YYYY-MM-DD. Words like a weekday or a date mean `move_date`; a project name means `move`.
   - "log 7h for Tuesday" → `scale_day` with the date and the total in minutes; the rows share it by their size.
   - Work done outside Claude Code: "add 1h client call for Acme yesterday" → `add` with project, date (YYYY-MM-DD), minutes, a short title, and a one-sentence description if the user gave details.
   - If `move` or `add` names a project that doesn't exist, the tool says so: ask the user "X isn't a project yet. Create it?" and only on yes repeat the edit with `new_project: true`.
   - "split 1" → call `review_row` for row 1, decide a sensible split by topic from the pieces, apply it with `split`, then show the table and say in one line how you split it.
   - Changing work already submitted ("yesterday's entry was wrong"): it is no longer in this review. Tell the user to edit or delete that row directly in their Google Sheet (give the month's link if you have it).
   If a request is ambiguous, ask one short question instead of guessing. If a tool returns an error, tell the user the message in plain words.
5. Submitting needs a clear yes from the user for the table they last saw: "submit" (or "yes submit", "send it") is that yes. For unclear words ("done", "ok"), or "submit" in the same message as changes, apply the changes, show the table, then ask once: "Submit these rows to your timesheets?" Held-back rows must be answered first: a held-back row never goes in on silence.
6. On a yes: call `review_submit` (without `direct`) and show its result briefly, including the links. Handle sign-in and Google errors as in **Submit now**, step 3.

If the user cancels or leaves at any point, tell them in one line that nothing was submitted and the work stays pending; changes made in a review are kept for the next `/timesheet:submit review`.
