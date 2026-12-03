<p align="center"><img src="assets/icon.png" alt="Timesheet icon" width="96"></p>

# Timesheet for Claude Code

Timesheet tracks the time you spend working with Claude Code, per project and per feature, without timers. Every 24 hours it groups the work into short entries and writes them to a timesheet in your own Google Drive, with nothing to fill in and no questions.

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

1. **Tracking.** Once started, every Claude Code session on this computer is tracked, in any folder or repository you haven't ignored. It stays on across windows, restarts and days. The status line shows `● Timesheet active`.
2. **Work blocks.** Time counts from each prompt until Claude finishes. Gaps longer than 10 minutes are not counted, and neither is a wait longer than that on a permission prompt Claude showed you. Change the 10 minutes with `/timesheet:settings`.
3. **Automatic submit.** Every 24 hours, on your first prompt after that, Timesheet groups the finished work into features (for example "Fix checkout tax rounding") in the background and writes them to your sheet. It decides everything itself:
   - **Project** is the GitHub repository name, or the folder name when there is no repository. Work done in the wrong folder is moved to the project it belongs to.
   - **Features**: short sessions on the same thing become one entry. More work on a feature later the same day is added to its row.
   - **Ticket ids** found in your prompts or branch name go at the start of the title: "[SHOP-482] Fix checkout tax rounding".
   - **Logged time** is the real time rounded up to the next 15 minutes. Sessions running side by side are each counted.
   - Change the 24 hours with `/timesheet:settings auto 12`, or turn it off with `/timesheet:settings auto off`.
4. **Held back.** Anything that looks personal or unclear is never written by the automatic submit. The status line shows `(review needed)`, and your next `/timesheet:submit` asks whether to publish it or leave it out.
5. **Submit now.** `/timesheet:submit` does the same at once, without waiting. `/timesheet:submit review` shows the rows first, so you can change anything in plain words: "make 2 one hour", "merge 3 into 1", "move 5 to Acme", "add 1h client call yesterday".
6. **The sheet.** One file per month in a "Timesheets" folder, with a Summary tab and a tab per project. A day has an entry only if you worked. Saturdays and Sundays are always yellow; past working days with no work are a light pink. Edit times or text in the sheet whenever you like.

After `/timesheet:start` and the Google sign-in, entries are written to your own Google Drive without asking each time. Turn the automatic submit off if you want to confirm every submit yourself.

## Commands

| Command | What it does |
| --- | --- |
| `/timesheet:start` | Turn tracking on for every session on this computer |
| `/timesheet:stop` | Submit pending work, then turn tracking off |
| `/timesheet:pause` | Pause tracking until `/timesheet:resume`, or for a set time: `/timesheet:pause 30m` |
| `/timesheet:resume` | Carry on tracking after a pause |
| `/timesheet:status` | Today's time per project and what is still pending |
| `/timesheet:submit` | Submit tracked work to Google Sheets now. `/timesheet:submit review` shows the rows first; add days to submit only those: `/timesheet:submit today` |
| `/timesheet:edit` | Change an entry already in the sheet, in plain words: `/timesheet:edit yesterday's checkout entry should be 2h` |
| `/timesheet:add` | Add work done outside Claude Code: `/timesheet:add 1h client call for acme yesterday` |
| `/timesheet:standup` | Bring the sheet up to date, then show what you did on your last working day and today so far |
| `/timesheet:settings` | Show or change how often the automatic submit runs, the idle gap and your days off |
| `/timesheet:doctor` | Check that tracking, the status line and Google are working |
| `/timesheet:uninstall` | Put your Claude Code settings back before removing the plugin |
| `/timesheet:ignore` | Stop tracking the current project (e.g. personal work) |
| `/timesheet:unignore` | Track the current project again |
| `/timesheet:login` | Connect your Google account |
| `/timesheet:logout` | Disconnect your Google account on this computer |

## What it runs, stores and sends

**Runs on your computer**
- Hooks on prompt, tool use, permission prompts, stop, session start and session end. Each one appends a timestamped line to a local log; they never print anything into your conversation and take about 40 ms.
- A local MCP server (plain Node, no dependencies) for the review and Google tools.
- When an automatic submit is due, a background `claude -p` run that only groups the work. It can use two tools, both Timesheet's own, and is not tracked as work.
- A status line script, copied into the plugin's data folder.

**Changes to your Claude Code settings** (made by `/timesheet:start`, in your user `settings.json`)
- Adds the status line. If you already have one, Timesheet is appended to the end of it; your previous setting is saved so it can be restored.
- Adds `mcp__plugin_timesheet_timesheet__*` to your allowed permissions, so review edits don't ask each time. It allows only this plugin's own tools.
- `/timesheet:uninstall` undoes both changes.

**Stored locally**, in the plugin's data folder (readable only by you)
- Activity logs: timestamps, session and project ids, the first 2,000 characters of each prompt, the first 600 characters of Claude's final reply to it (secrets removed), the names of files Claude edited, and the git branch name (only to find a ticket id). They are used to name features. File contents, commands and tool results are never stored. Logs are deleted after 30 days once everything in them is submitted; unsubmitted work is never deleted.
- Your Google sign-in token, kept in the macOS Keychain, the Linux keyring (`secret-tool`) or Windows DPAPI, or a file only you can read if none is available.

**Sent to Claude**
- During a submit (automatic or `/timesheet:submit`), a sub-agent reads your prompts, the start of Claude's replies, the edited file names and the branch name to group and name features. Secrets (API keys, tokens, passwords, private keys, credentials in URLs) are removed first. This uses your own Claude Code and counts towards your usage; nothing goes to a third-party service.

**Sent to Google**, only after you sign in, on each automatic submit and each `/timesheet:submit`
- Project names, dates, feature titles, short descriptions and times. Prompts, replies, file names and code are never sent. Work that looks personal or unclear is sent only after you say so.
- Hosts: `accounts.google.com`, `oauth2.googleapis.com`, `www.googleapis.com`, `sheets.googleapis.com`.
- Access scope: `drive.file`, the only one requested. Google itself limits it to the files Timesheet created: no other sheet, document or file in your Drive can be read, listed or changed, even if the plugin tried.

Sign-in uses Google's standard flow for desktop apps: your browser opens Google, then returns to a page served by the plugin on your own computer (`127.0.0.1`) to finish. No server of ours is involved.

## Privacy

There is no Timesheet server, no analytics and no telemetry. Your data lives on your computer and in your own Google Drive. Run `/timesheet:logout` to remove the sign-in, and revoke access any time at https://myaccount.google.com/permissions.

## License

MIT
