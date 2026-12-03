import fs from 'node:fs';
import path from 'node:path';
import { eventsDir, ensurePrivateDir, lockDownDataDir } from './paths.mjs';
import { localDate } from './time.mjs';

const FILE_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

export function appendEvent(dataDir, ev) {
  const dir = eventsDir(dataDir);
  if (!fs.existsSync(dir)) {
    lockDownDataDir(dataDir);
    ensurePrivateDir(dir);
  }
  fs.appendFileSync(path.join(dir, `${localDate(ev.t)}.jsonl`), JSON.stringify(ev) + '\n', { mode: 0o600 });
}

export function listEventDates(dataDir) {
  try {
    return fs.readdirSync(eventsDir(dataDir))
      .map((f) => FILE_RE.exec(f)?.[1])
      .filter(Boolean)
      .sort();
  } catch {
    return [];
  }
}

export function readEvents(dataDir, dates) {
  const out = [];
  for (const date of dates) {
    let text;
    try { text = fs.readFileSync(path.join(eventsDir(dataDir), `${date}.jsonl`), 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const ev = JSON.parse(line);
        if (typeof ev.t === 'number' && typeof ev.s === 'string' && typeof ev.e === 'string') out.push(ev);
      } catch {}
    }
  }
  return out;
}
