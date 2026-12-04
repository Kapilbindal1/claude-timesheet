import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-config-'));
// A pretend home folder, so project detection never looks at the real one.
process.env.TIMESHEET_HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-home-')));
fs.mkdirSync(path.join(process.env.TIMESHEET_HOME, 'Desktop'));
// Keeps the old sign-in cleanup away from the real keychain.
process.env.TIMESHEET_TOKEN_STORE = 'file';
