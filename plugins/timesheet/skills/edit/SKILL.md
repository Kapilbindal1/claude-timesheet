---
description: Change an entry in a project's timesheet - its time, title, description or type - move it to another project, or remove it. Say it in plain words.
argument-hint: "<what to change, e.g. yesterday's checkout entry should be 2h>"
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
Change an entry in the user's timesheets. Keep your messages short.

The user typed: "$ARGUMENTS"

1. List the entries of the days the user means. No day named: leave `--from` and `--to` out (the last 7 days).

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" entries --data "${CLAUDE_PLUGIN_DATA}" --from 2026-12-01 --to 2026-12-04
```

2. Find the entry they mean from its project, title and description.
   - Exactly one fits: go on.
   - Several fit, or none: show the entries of those days as a short list (date, project, title, time; never the entry ids) and ask which one, in one line.
   - Nothing was typed after the command: show that list and ask what to change.
3. Apply the change with the entry's id. Use only the options that apply; put each value in single quotes, and write an apostrophe inside a value as `'\''`.

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" edit --data "${CLAUDE_PLUGIN_DATA}" --entry '<id>' --minutes 120 --title '…' --description '…' --type fix --move '<project name>' --keep --remove
```

   - `--minutes`: the new logged time ("2h" → 120; "add 30 minutes" → its current time plus 30).
   - `--type`: `feature`, `fix`, `enhancement` or `other`.
   - `--move`: put the entry in another project's timesheet.
   - `--keep`: the entry is marked "personal?" and the user says it is work.
   - `--remove`: "delete it", "that wasn't work".
   Several entries: one command each.
4. Show the result in one line.

Change only what was asked. Never show entry ids to the user.
