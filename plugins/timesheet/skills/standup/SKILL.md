---
description: Standup notes - brings the project timesheets up to date, then shows what you did on your last working day and today so far, ready to read out.
argument-hint: "[a day, e.g. friday]"
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
Give the user their standup notes. Ask nothing.

The user typed after the command (may be empty): "$ARGUMENTS"

Run this command with a timeout of 5 minutes. If the text above names one day, add it after `standup` as YYYY-MM-DD.

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" standup --data "${CLAUDE_PLUGIN_DATA}"
```

Show its output exactly as returned. Add nothing else.
