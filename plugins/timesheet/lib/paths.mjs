import fs from 'node:fs';
import path from 'node:path';

const usable = (dir) => typeof dir === 'string' && dir.trim() && !dir.includes('${') && path.isAbsolute(dir);

export function resolveDataDir(explicit) {
  const dir = [explicit, process.env.CLAUDE_PLUGIN_DATA].find(usable);
  if (!dir) throw new Error('Plugin data directory is not set (CLAUDE_PLUGIN_DATA)');
  return dir;
}

export function ensurePrivateDir(dir) {
  const created = fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (created) {
    try { fs.chmodSync(dir, 0o700); } catch {}
  }
  return dir;
}

export function lockDownDataDir(dataDir) {
  ensurePrivateDir(dataDir);
  try { fs.chmodSync(dataDir, 0o700); } catch {}
}

export const eventsDir = (dataDir) => path.join(dataDir, 'events');

export function logError(dataDir, where, err) {
  try {
    ensurePrivateDir(dataDir);
    const file = path.join(dataDir, 'errors.log');
    try { if (fs.statSync(file).size > 1_000_000) fs.truncateSync(file, 0); } catch {}
    const msg = err && err.stack ? err.stack : String(err);
    fs.appendFileSync(file, `${new Date().toISOString()} [${where}] ${msg}\n`, { mode: 0o600 });
  } catch {}
}

// Problems logged since a moment: how many, and the first line of the latest ones.
export function recentErrors(dataDir, since) {
  let text = '';
  try { text = fs.readFileSync(path.join(dataDir, 'errors.log'), 'utf8'); } catch {}
  const hits = [];
  for (const line of text.split('\n')) {
    const m = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z) \[([^\]]*)\] (.*)$/.exec(line);
    if (m && Date.parse(m[1]) >= since) hits.push({ at: Date.parse(m[1]), where: m[2], message: m[3].slice(0, 160) });
  }
  return hits;
}
