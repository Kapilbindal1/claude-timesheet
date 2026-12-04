---
description: Export a month of timesheets from every project to one Google Sheets file (a Summary tab and a tab per project), through the Google Drive connector already connected to Claude. Replaces the month's file if it already exists.
argument-hint: "[month, e.g. november] [name]"
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
Export one month of the user's project timesheets to Google Sheets. The timesheets live in each project's `.timesheet` folder on this computer. This command builds one spreadsheet file from them, already in its final design, and uploads it to the user's Google Drive, where it becomes a Google Sheet. Keep your messages short.

The user typed after the command (may be empty): "$ARGUMENTS"

## The one rule that comes before everything

This export touches only its own files: Google Sheets whose title starts with `filePrefix` from step 3 ("Timesheet - <Month Year> - ").
- The only Drive search you may run is the one in step 5, which returns titles and ids only.
- Never open, read, download, change, trash, list or browse any other file or folder in the user's Google Drive, not even to check something. If a step seems to need another file, stop and tell the user instead.

## 1. Check the connector

Look at the tools you have. You need a Google Drive connector with tools to create (upload) a file, search files and move a file to trash. Never ask the user to sign in and never ask for a password or key.

If you have none, stop and say: "No Google Drive connector is connected to Claude. Connect Google Drive in Claude's connector settings, then run /timesheet:export again." Change nothing.

## 2. The name on the file

The file is named `Timesheet - <Month Year> - <name>`, for example `Timesheet - December 2026 - Priya`.
The text typed after the command can hold a month, a name, both or nothing. A month ("december", "nov", "2026-11", "last month") is the month to export and is never the name.
- A name was typed after the command: save it with `node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" name '<name>' --data "${CLAUDE_PLUGIN_DATA}"`.
- No name typed: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" name --data "${CLAUDE_PLUGIN_DATA}"`. If it says no name is saved, ask "What name should go on the timesheet file?" (any name they like) and save it the same way.

## 3. Build the month's file

Run this with a timeout of 5 minutes. It first brings every project's timesheet up to date, then writes the spreadsheet file. The month is YYYY-MM; no month named means the current month.

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" export 2026-12 --data "${CLAUDE_PLUGIN_DATA}"
```

It prints JSON: `fileName`, `filePrefix`, `files`, `projects`, `toCheck` and `upload`. Never show the JSON or entry ids to the user.

- `projects` is empty: tell the user there is nothing to export for that month, and stop.
- `upToDate` is false: carry on, and repeat its `note` in one line at the end.

## 4. Rows that look personal

If `toCheck` is not empty, show those rows (date, project, title, time) and ask once whether to include them or leave them out. Nothing that looks personal leaves this computer on silence.
- Include: for each, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" edit --data "${CLAUDE_PLUGIN_DATA}" --entry '<entry>' --keep`.
- Leave out: collect their `entry` ids.
Then run the export command of step 3 again, adding `--skip <id1>,<id2>` for the rows to leave out, and use the new JSON.

## 5. Look for the month's file in Drive

Search once with exactly this query, with content snippets excluded (`excludeContentSnippets: true`), so only titles and ids come back:

`title contains '<filePrefix>' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false and owner = 'me'`

Ignore every result whose title does not start with `filePrefix`. From the rest:
- **Same title** as `fileName` (one or several): these are the earlier exports of this month. They are replaced in step 6.
- **No same title, but a close one** (it differs only in capitals, spacing, punctuation, a short form or an initial, such as "Priya" and "Priya S"): ask "Did you mean <existing title>, or is this a different timesheet?" If they mean the existing one, save that name (step 2), run step 3 again, and treat that file as the same title.
- **Nothing**: this is a new file.

## 6. Upload, then replace

Drive cannot change the content of an existing file, so an update is a fresh upload that takes the old file's place.

1. Upload with the Drive create tool, using `upload` from step 3 exactly: `title`, `contentMimeType`, and `base64Content` (a file reference; pass it as it is, never read or encode the file yourself). Do not disable conversion: Drive must turn it into a Google Sheet.
2. Only after the upload succeeded: move each same-title file from step 5 to trash. They stay in the user's Drive trash for 30 days. If the upload failed, trash nothing and show the error.
3. Record the new file, and forget each replaced one:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" exported 2026-12 --id '<new file id>' --title '<title>' --data "${CLAUDE_PLUGIN_DATA}"
node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" exported 2026-12 --id '<replaced file id>' --title '<title>' --forget --data "${CLAUDE_PLUGIN_DATA}"
```

The timesheets on this computer are the source: the file is rebuilt from them each time, so changes made by hand in the Google Sheet are not carried over. If the user wants to change an entry, they use /timesheet:edit.

## 7. Finish

Tell the user in one or two lines: the file's title and its link (`https://docs.google.com/spreadsheets/d/<id>/edit`), whether it is new or replaced an earlier one, and each project's logged hours from `projects`. When it replaced one, say that the link is new and the old file is in the trash, so anyone it was shared with needs the new link. Add the `note` from step 3 if there was one.
