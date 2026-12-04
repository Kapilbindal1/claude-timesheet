import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SERVICE = 'claude-timesheet';
const ACCOUNT = 'google-refresh-token';

const run = (cmd, args) => {
  try { spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: 'ignore' }); } catch {}
};

// Versions before 0.4.0 signed in to Google and kept a sign-in on this computer. Nothing uses it
// any more, so it is removed: the stored token, and the file that said which account was connected.
// Returns true when something was there.
export function dropOldSignIn(dataDir) {
  const link = path.join(dataDir, 'google.json');
  const files = [link, path.join(dataDir, 'google-token.json'), path.join(dataDir, 'google-token.dpapi')];
  if (!files.some((f) => fs.existsSync(f))) return false;
  if (!process.env.TIMESHEET_TOKEN_STORE) {
    if (process.platform === 'darwin') run('security', ['delete-generic-password', '-s', SERVICE, '-a', ACCOUNT]);
    if (process.platform === 'linux') run('secret-tool', ['clear', 'service', SERVICE, 'account', ACCOUNT]);
  }
  for (const f of files) { try { fs.unlinkSync(f); } catch {} }
  return true;
}
