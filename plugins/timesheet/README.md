<p align="center"><img src="assets/icon.png" alt="Timesheet icon" width="96"></p>

# Timesheet for Claude Code

Timesheet tracks the time you spend working with Claude Code and fills a timesheet inside each project, without timers and without questions. Each project gets a `.timesheet` folder holding one CSV file per month. Nothing leaves your computer unless you export it.

## Install

```
/plugin marketplace add Kapilbindal1/claude-timesheet
/plugin install timesheet@claude-timesheet
```

Then turn tracking on:

```
/timesheet:start
```

Requires Node.js 18 or later on your PATH. Works on macOS, Linux and Windows.

## How it works

1. **Tracking.** Once started, every Claude Code session on this computer is tracked. It stays on across windows, restarts and days. The status line shows `● Timesheet active`.
2. **Which project.** Work is matched to a project by the files Claude reads and edits, not by where the session was started. So it makes no difference whether you start Claude inside the project, in a worktree, or in one general terminal that works across several projects. A project is:
   - a git repository (a worktree counts as its main repository),
   - else a folder that already has a `.timesheet` folder,
   - else a folder directly under Desktop, Documents or Downloads (a plain folder of documents is a project too),
   - else the folder the session was started in.

   Talk that touches no files goes with the work around it in the same session. General chat that belongs to no project is written to no timesheet.
3. **Time.** Time counts from each prompt until Claude finishes. Gaps longer than 10 minutes are not counted, and neither is a wait longer than that on a permission prompt. Change the 10 minutes with `/timesheet:doctor idle 15`.
4. **Writing the timesheet.** When a session ends, and when the next one starts, a background run groups the finished work into entries and writes them to each project's sheet. It runs at most once an hour. `/timesheet:standup`, `/timesheet:export` and `/timesheet:stop` bring everything up to date first.
   - **Entries**: short sessions on the same thing become one entry. Work under 30 minutes joins the related entry of that project and day. Small work related to nothing goes into one small-tasks entry per project and day, which lists the tasks separated by commas, so a day of quick jobs is one row, not ten.
   - **More work on an entry the same day** adds to its hours, and its description is rewritten to cover both parts.
   - **Type**: Feature, Bug fix, Enhancement or Other.
   - **Ticket ids** found in your prompts or branch name go at the start of the title: "[SHOP-482] Fix checkout tax rounding".
   - **Logged time** is the real time rounded up to the next 15 minutes.
5. **The sheet.** `<project>/.timesheet/2026-12.csv`, with the columns Date, Title, Description, Type, Real hours, Logged hours, Check and Entry ID. Open it in any spreadsheet app and edit it freely; columns you add are kept. The folder ignores itself in git, so it is never committed. A copy is kept in the plugin's data folder, so a deleted or cleaned project folder gets its sheet back on the next write. The other way round works too: after the plugin is removed and installed again, `/timesheet:start` and `/timesheet:export` find the `.timesheet` folders under your home folder, so old months can still be exported.
6. **Export.** `/timesheet:export` builds one spreadsheet for a month from every project, named `Timesheet - <Month Year> - <your name>`, with a Summary tab and a tab per project, and uploads it to your Google Drive as a Google Sheet. It uses the Google Drive connector already connected to your Claude account; the plugin never asks you to sign in. It looks in your Drive only for a spreadsheet with that title and opens no other file. Drive cannot change an existing file, so a later export of the same month uploads a fresh file and moves the old one to trash: the link changes each time.

## Commands

| Command | What it does |
| --- | --- |
| `/timesheet:start` | Turn tracking on, or carry on after a pause |
| `/timesheet:pause` | Pause tracking until `/timesheet:start`, or for a set time: `/timesheet:pause 30m` |
| `/timesheet:stop` | Write pending work to the timesheets, then turn tracking off |
| `/timesheet:ignore` | Stop tracking the current project; `/timesheet:ignore undo` tracks it again |
| `/timesheet:status` | Today's time per project, what is not yet written, and talk that matched no project |
| `/timesheet:standup` | Bring the timesheets up to date, then show your last working day and today so far |
| `/timesheet:edit` | Change, move or remove an entry, in plain words: `/timesheet:edit yesterday's checkout entry should be 2h` |
| `/timesheet:add` | Add work done outside Claude Code: `/timesheet:add 1h client call for acme yesterday` |
| `/timesheet:export` | Upload a month of every project's timesheet to Google Drive as one Google Sheet |
| `/timesheet:doctor` | Check that tracking and the background run are working; change the idle gap |
| `/timesheet:uninstall` | Put your Claude Code settings back before removing the plugin |

## What it runs, stores and sends

**Runs on your computer**
- Hooks on prompt, tool use, permission prompts, stop, session start and session end. Each one appends a timestamped line to a local log; they never print anything into your conversation and take about 40 ms.
- At a session's end or start, at most once an hour, a background `claude -p` run that only groups the work. It has no tools, loads no MCP servers and is not tracked as work.
- A status line script, copied into the plugin's data folder.

**Changes to your Claude Code settings** (made by `/timesheet:start`, in your user `settings.json`)
- Adds the status line. If you already have one, Timesheet is appended to the end of it; your previous setting is saved so it can be restored. `/timesheet:uninstall` undoes it.

**Stored locally**
- In the plugin's data folder (readable only by you): activity logs with timestamps, session ids, the project folder each tool call worked in, the first 2,000 characters of each prompt, the first 600 characters of Claude's final reply to it (secrets removed), the names of files Claude edited, and the git branch name (only to find a ticket id). File contents, commands and tool results are never stored. Logs are deleted after 30 days once everything in them is written to a timesheet; work not yet written is never deleted.
- In each project: the `.timesheet` folder with its monthly CSV files.
- In the plugin's data folder, after an export: the spreadsheet file that was uploaded, and the id of the Google Sheet it became.

**Sent to Claude**
- The background run reads your prompts, the start of Claude's replies, the edited file names and the branch name to group and name entries. Secrets (API keys, tokens, passwords, private keys, credentials in URLs) are removed first. This uses your own Claude Code and counts towards your usage, typically a few thousand tokens per run; nothing goes to a third-party service.

**Sent to Google**
- Nothing, by the plugin. `/timesheet:export` writes a month's entries (dates, titles, descriptions, times) to a spreadsheet file in the plugin's data folder, and Claude uploads that file through the Google Drive connector you connected yourself. Entries that look personal are marked `personal?` in the sheet and are exported only after you say so.

## Privacy

There is no Timesheet server, no analytics and no telemetry. Your data lives on your computer, and in your own Google Drive only if you export it.

## License

MIT
