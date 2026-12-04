<p align="center"><img src="plugins/timesheet/assets/icon.png" alt="Timesheet icon" width="96"></p>

# Timesheet for Claude Code

A Claude Code plugin that tracks the time you spend working with Claude and fills a timesheet inside each project, automatically. A month can be exported to Google Drive as a Google Sheet, through the Google Drive connector on your own Claude account.

```
/plugin marketplace add Kapilbindal1/claude-timesheet
/plugin install timesheet@claude-timesheet
/timesheet:start
```

- [Full documentation](plugins/timesheet/README.md)
- [Website](https://kapilbindal1.github.io/claude-timesheet/)
- [Privacy policy](https://kapilbindal1.github.io/claude-timesheet/privacy/)
- [Terms of service](https://kapilbindal1.github.io/claude-timesheet/terms/)

## Repository layout

| Path | Contents |
| --- | --- |
| `.claude-plugin/marketplace.json` | Marketplace that lists the plugin |
| `plugins/timesheet/` | The plugin |
| `site/` | Website, privacy policy and terms (GitHub Pages) |
| `test/` | Tests: `npm test` (Node 18+) |

## License

MIT, by Innow8Apps.
