<p align="center"><img src="assets/icon.png" alt="Timesheet icon" width="96"></p>

# Timesheet for Claude Code

Timesheet tracks the time you spend working with Claude Code, per project and per feature, without timers. When you are ready, it groups the work into short entries, lets you review and correct them in the chat, and writes them to a timesheet in your own Google Drive.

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
3. **Review.** `/timesheet:submit` groups your work into features (for example "Fix checkout tax rounding"), with a title, a short description and time rounded to 15 minutes. You change anything in plain words: "make 2 one hour", "merge 3 into 1", "move 5 to Acme", "add 1h client call yesterday", "the 25th was a holiday".
4. **Submit.** Confirmed rows go to Google Sheets: one file per month in a "Timesheets" folder, with a Summary tab and a tab per project. Days off and holidays are marked. Rows you edit by hand in Sheets are never overwritten.

Nothing is sent anywhere until you confirm a submit.

## Commands

| Command | What it does |
| --- | --- |
| `/timesheet:start` | Turn tracking on for every session on this computer |
| `/timesheet:stop` | Submit pending work, then turn tracking off |
| `/timesheet:status` | Today's time per project and what is still pending |
| `/timesheet:submit` | Review tracked work and submit it to Google Sheets. Add days to review only those: `/timesheet:submit today` |
| `/timesheet:settings` | Show or change the idle gap and your days off |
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
- A status line script, copied into the plugin's data folder.

**Changes to your Claude Code settings** (made by `/timesheet:start`, in your user `settings.json`)
- Adds the status line. If you already have one, Timesheet is appended to the end of it; your previous setting is saved so it can be restored.
- Adds `mcp__plugin_timesheet_timesheet__*` to your allowed permissions, so review edits don't ask each time. It allows only this plugin's own tools.
- `/timesheet:uninstall` undoes both changes.

**Stored locally**, in the plugin's data folder (readable only by you)
- Activity logs: timestamps, session and project ids, the first 2,000 characters of each prompt, the first 600 characters of Claude's final reply to it (secrets removed), and the names of files Claude edited. They are used to name features. File contents, commands and tool results are never stored. Logs are deleted after 30 days once everything in them is submitted; unsubmitted work is never deleted.
- Your Google sign-in token, kept in the macOS Keychain, the Linux keyring (`secret-tool`) or Windows DPAPI, or a file only you can read if none is available.

**Sent to Claude**
- During `/timesheet:submit`, a sub-agent reads your prompts, the start of Claude's replies and the edited file names to group and name features. Secrets (API keys, tokens, passwords, private keys, credentials in URLs) are removed first. This uses your normal Claude Code session; nothing goes to a third-party service.

**Sent to Google**, only after you sign in and confirm a submit
- Project names, dates, feature titles, short descriptions, times, and any holiday or leave notes. Prompts, replies, file names and code are never sent.
- Hosts: `accounts.google.com`, `oauth2.googleapis.com`, `www.googleapis.com`, `sheets.googleapis.com`.
- Access scope: `drive.file`, which lets Timesheet see only the files it created, nothing else in your Drive.

Sign-in uses Google's standard flow for desktop apps: your browser opens Google, then returns to a page served by the plugin on your own computer (`127.0.0.1`) to finish. No server of ours is involved.

## Privacy

There is no Timesheet server, no analytics and no telemetry. Your data lives on your computer and in your own Google Drive. Run `/timesheet:logout` to remove the sign-in, and revoke access any time at https://myaccount.google.com/permissions.

## License

MIT
