import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { updateState, readState, readSubmitted, writeJsonAtomic } from '../plugins/timesheet/lib/store.mjs';
import { pendingSegments, startReview } from '../plugins/timesheet/lib/review.mjs';
import { purgeOldLogs } from '../plugins/timesheet/lib/purge.mjs';
import { listEventDates } from '../plugins/timesheet/lib/events.mjs';
import { localDate } from '../plugins/timesheet/lib/time.mjs';

const CLI = fileURLToPath(new URL('../plugins/timesheet/scripts/cli.mjs', import.meta.url));
const MIN = 60000;
const NOW = new Date(2026, 11, 3, 12).getTime();
const daysAgo = (n, h = 10) => new Date(2026, 11, 3 - n, h).getTime();

function dataWith(events) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-purge-'));
  updateState(dataDir, (s) => { s.tracking = true; });
  fs.mkdirSync(path.join(dataDir, 'events'));
  for (const ev of events) fs.appendFileSync(path.join(dataDir, 'events', `${localDate(ev.t)}.jsonl`), JSON.stringify({ v: 1, ...ev }) + '\n');
  return dataDir;
}
const turn = (s, p, t, mins, x) => [{ t, e: 'prompt', s, p, n: p, x }, { t: t + mins * MIN, e: 'stop', s, p }];
const markSubmitted = (d) => {
  const sub = readSubmitted(d);
  for (const s of pendingSegments(d, NOW, new Set(), { includeIgnored: true })) sub.segments[s.id] = { end: s.end, entry: 'x', at: NOW };
  writeJsonAtomic(path.join(d, 'submitted.json'), sub);
};

test('purge: logs older than 30 days are deleted once submitted; recent logs stay', () => {
  const d = dataWith([...turn('a', 'app', daysAgo(45), 30, 'old'), ...turn('b', 'app', daysAgo(5), 30, 'recent')]);
  markSubmitted(d);
  const r = purgeOldLogs(d, NOW);
  assert.deepEqual(r.deleted, [localDate(daysAgo(45))]);
  assert.deepEqual(listEventDates(d), [localDate(daysAgo(5))]);
  assert.equal(Object.keys(readSubmitted(d).segments).length, 1);
  assert.equal(startReview(d, NOW).segments, 0);
});

test('purge: work not yet submitted is never deleted, however old', () => {
  const d = dataWith([...turn('a', 'app', daysAgo(60), 30, 'never submitted'), ...turn('b', 'app', daysAgo(45), 30, 'submitted')]);
  const sub = readSubmitted(d);
  const later = pendingSegments(d, NOW).find((s) => s.prompt === 'submitted');
  sub.segments[later.id] = { end: later.end, entry: 'x', at: NOW };
  writeJsonAtomic(path.join(d, 'submitted.json'), sub);
  assert.deepEqual(purgeOldLogs(d, NOW).deleted, []);
  assert.equal(listEventDates(d).length, 2);
});

test('purge: runs once a day, and never while a submit is unconfirmed', () => {
  const d = dataWith(turn('a', 'app', daysAgo(45), 30, 'old'));
  markSubmitted(d);
  fs.writeFileSync(path.join(d, 'submit-journal.json'), '{}');
  assert.deepEqual(purgeOldLogs(d, NOW).deleted, []);
  fs.unlinkSync(path.join(d, 'submit-journal.json'));
  assert.equal(purgeOldLogs(d, NOW).deleted.length, 1);
  assert.equal(readState(d).lastPurge, localDate(NOW));
});

test('ignore and unignore: the current project stops being tracked and leaves reviews, then comes back', () => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-proj-')));
  const d = dataWith(turn('a', cwd, daysAgo(1), 30, 'work here'));
  const cli = (cmd) => spawnSync(process.execPath, [CLI, cmd, '--data', d], { cwd, encoding: 'utf8' }).stdout;
  assert.match(cli('ignore'), /^Ignored: /);
  assert.match(cli('ignore'), /already ignored/);
  assert.equal(pendingSegments(d).length, 0);
  assert.match(cli('unignore'), /Tracking .* again\.\nEarlier work here/);
  assert.equal(pendingSegments(d).length, 1);
  assert.match(cli('unignore'), /is not ignored/);
});
