import fs from 'node:fs';
import path from 'node:path';
import { eventsDir } from './paths.mjs';
import { listEventDates } from './events.mjs';
import { readState, updateState, readSubmitted, writeJsonAtomic } from './store.mjs';
import { pendingSegments } from './pending.mjs';
import { localDate, shiftDate } from './time.mjs';

export const KEEP_DAYS = 30;

// Deletes activity logs older than 30 days once everything in them is written to a timesheet.
// Work not yet written is never deleted, and nothing runs while a write is unfinished.
export function purgeOldLogs(dataDir, now = Date.now(), { force = false } = {}) {
  const today = localDate(now);
  if (!force && readState(dataDir).lastPurge === today) return { deleted: [] };
  if (fs.existsSync(path.join(dataDir, 'sync-journal.json'))) return { deleted: [] };

  const cutoff = shiftDate(today, -KEEP_DAYS);
  const pending = pendingSegments(dataDir, now, { includeIgnored: true, includeLive: true }).map((s) => s.date).sort();
  // A day's log can hold the start of work that continues into the next day, so keep one extra day.
  const keepFrom = pending.length ? [cutoff, shiftDate(pending[0], -1)].sort()[0] : cutoff;
  const deleted = [];
  for (const date of listEventDates(dataDir)) {
    if (date >= keepFrom) continue;
    try {
      fs.unlinkSync(path.join(eventsDir(dataDir), `${date}.jsonl`));
      deleted.push(date);
    } catch {}
  }

  if (deleted.length) {
    const submitted = readSubmitted(dataDir);
    const [y, m, d] = keepFrom.split('-').map(Number);
    const limit = new Date(y, m - 1, d - 2).getTime();
    for (const [id, s] of Object.entries(submitted.segments)) if (s.end < limit) delete submitted.segments[id];
    writeJsonAtomic(path.join(dataDir, 'submitted.json'), submitted);
  }
  updateState(dataDir, (s) => { s.lastPurge = today; });
  return { deleted };
}
