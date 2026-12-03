---
description: Standup notes - submits your latest work to the timesheet, then shows what you did on your last working day and today so far, ready to read out.
argument-hint: "[a day, e.g. friday]"
disable-model-invocation: true
allowed-tools: mcp__plugin_timesheet_timesheet__* Agent
---
Give the user their standup notes. Ask nothing.

The user typed after the command (may be empty): "$ARGUMENTS"

1. Bring the timesheet up to date first, without asking anything:
   - Call `review_start`. If it says there is nothing to submit, go to step 2. If it says nothing was changed because of an unfinished review, go to step 2.
   - Launch the `timesheet:feature-classifier` agent with the Agent tool. Prompt: "Classify the pending timesheet work." Run it in the foreground; say nothing while it runs and do not show its reply. If it fails, carry on.
   - Call `review_submit` with `direct: true` and `hold: true`. Do not show its result. If it fails (sign-in needed, Google not reachable), remember that for step 3 and carry on.
2. Call `standup`. If the text above names one day, pass it as `date` (YYYY-MM-DD). Show the result exactly as returned.
3. Below it, add at most one line, only if it applies: work is held back as personal or unclear ("N rows are held back: run /timesheet:submit to decide"), or the timesheet could not be updated just now and why.
