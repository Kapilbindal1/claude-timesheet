---
description: Write pending work to the project timesheets, then turn tracking off.
disable-model-invocation: true
allowed-tools: Bash(node *) PowerShell(node *)
---
Run this command with a timeout of 5 minutes and show its output to the user as is. Add nothing else.

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" stop --data "${CLAUDE_PLUGIN_DATA}"
```
