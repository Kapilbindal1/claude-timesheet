import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deriveSegments } from '../plugins/timesheet/lib/blocks.mjs';
import { updateState, writeJsonAtomic } from '../plugins/timesheet/lib/store.mjs';
import {
  startReview, classifierInput, saveClassification, tableFor, editReview, rowDetails, buildRows,
} from '../plugins/timesheet/lib/review.mjs';
import { readDraft } from '../plugins/timesheet/lib/store.mjs';
import { redact, cleanTitle, cleanDescription } from '../plugins/timesheet/lib/redact.mjs';
import { localDate } from '../plugins/timesheet/lib/time.mjs';

const MIN = 60000;
const day = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();

function dataWith(events) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-rev-'));
  updateState(dataDir, (s) => { s.tracking = true; });
  fs.mkdirSync(path.join(dataDir, 'events'));
  for (const ev of events) {
    fs.appendFileSync(path.join(dataDir, 'events', `${localDate(ev.t)}.jsonl`), JSON.stringify({ v: 1, ...ev }) + '\n');
  }
  return dataDir;
}
const turn = (s, p, t, mins, x) => [
  { t, e: 'prompt', s, p, n: p, x },
  { t: t + mins * MIN, e: 'stop', s, p },
];
const NOW = day(5, 12);

test('segments: one per prompt, gaps go to the next prompt, ids stable', () => {
  const evs = [...turn('a', 'p', day(2, 10), 5, 'one'), ...turn('a', 'p', day(2, 10, 8), 4, 'two')];
  const segs = deriveSegments(evs, { now: NOW });
  assert.deepEqual(segs.map((s) => [s.prompt, (s.end - s.start) / MIN]), [['one', 5], ['two', 7]]);
  const more = deriveSegments([...evs, ...turn('a', 'p', day(2, 10, 15), 2, 'three')], { now: NOW });
  assert.deepEqual(more.slice(0, 2).map((s) => s.id), segs.map((s) => s.id));
});

test('acceptance 4: one feature across two sessions is one row; two tasks in a session are two rows', () => {
  const d = dataWith([
    ...turn('s1', 'app', day(2, 9), 30, 'Add CSV export to reports'),
    ...turn('s1', 'app', day(2, 9, 35), 25, 'Fix the flaky login test'),
    ...turn('s2', 'app', day(2, 14), 20, 'Continue CSV export: add headers'),
  ]);
  startReview(d, NOW);
  const input = classifierInput(d, NOW);
  const ids = input.projects[0].segments.map((s) => s.id);
  assert.equal(ids.length, 3);
  saveClassification(d, { projects: [{ project: 'app', features: [
    { feature: 'new', title: 'CSV export for reports', description: 'Added CSV export.', confidence: 'high', segments: [ids[0], ids[2]] },
    { feature: 'new', title: 'Fix flaky login test', description: 'Stabilised the test.', confidence: 'high', segments: [ids[1]] },
  ] }] }, NOW);
  const rows = buildRows(readDraft(d));
  assert.equal(rows.length, 2);
  const csv = rows.find((r) => r.title === 'CSV export for reports');
  assert.equal(csv.realMs, 50 * MIN);
  assert.equal(csv.logMinutes, 45);
});

test('rounding: nearest 15 minutes, minimum 15', () => {
  const d = dataWith([...turn('s1', 'app', day(2, 9), 3, 'Quick fix'), ...turn('s2', 'app', day(2, 11), 38, 'Bigger task')]);
  startReview(d, NOW);
  tableFor(d);
  assert.deepEqual(buildRows(readDraft(d)).map((r) => r.logMinutes).sort((a, b) => a - b), [15, 45]);
});

test('acceptance 8: earlier unsubmitted days appear under their own date', () => {
  const d = dataWith([...turn('s1', 'app', day(1, 9), 20, 'Day one work'), ...turn('s2', 'app', day(3, 9), 20, 'Day three work')]);
  startReview(d, NOW);
  const table = tableFor(d);
  assert.match(table, /1 Dec 2026[\s\S]*Day one work[\s\S]*3 Dec 2026[\s\S]*Day three work/);
});

test('short work is never dropped: it goes to the classifier, or gets its own row', () => {
  const d = dataWith([
    ...turn('s1', 'app', day(2, 9), 30, 'Main work'),
    ...turn('s2', 'app', day(2, 9, 45), 1, 'tiny question'),
    ...turn('s3', 'lonely', day(2, 16), 1, 'tiny elsewhere'),
  ]);
  startReview(d, NOW);
  const input = classifierInput(d, NOW);
  assert.deepEqual(input.projects.map((p) => p.segments.length), [2, 1]);
  tableFor(d);
  const rows = buildRows(readDraft(d));
  assert.equal(rows.length, 3);
  assert.ok(rows.some((r) => r.project === 'lonely' && r.title === 'tiny elsewhere'));
});

test('work still running is included up to the moment of the review; what follows comes back later', () => {
  const d = dataWith([
    ...turn('s1', 'app', day(5, 11), 10, 'Earlier work'),
    { t: day(5, 11, 20), e: 'prompt', s: 's1', p: 'app', n: 'app', x: 'Work in progress' },
    { t: day(5, 11, 24), e: 'beat', s: 's1', p: 'app' },
  ]);
  const r = startReview(d, day(5, 11, 25));
  assert.equal(r.segments, 2);
  const live = Object.values(readDraft(d).segments).find((s) => s.prompt === 'Work in progress');
  assert.equal(live.end, day(5, 11, 25));
  writeJsonAtomic(path.join(d, 'submitted.json'), { entries: ['x'], segments: Object.fromEntries(
    Object.values(readDraft(d).segments).map((s) => [s.id, { end: s.end, entry: 'x', at: 0 }])) });
  fs.appendFileSync(path.join(d, 'events', '2026-12-05.jsonl'), [
    { v: 1, t: day(5, 11, 32), e: 'beat', s: 's1', p: 'app' },
    { v: 1, t: day(5, 11, 35), e: 'stop', s: 's1', p: 'app' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');
  startReview(d, day(5, 13));
  const rest = Object.values(readDraft(d).segments);
  assert.equal(rest.length, 1);
  assert.deepEqual([rest[0].prompt, rest[0].start, rest[0].end], ['Work in progress', day(5, 11, 25), day(5, 11, 35)]);
  writeJsonAtomic(path.join(d, 'submitted.json'), { entries: ['x'], segments: {
    ...JSON.parse(fs.readFileSync(path.join(d, 'submitted.json'), 'utf8')).segments,
    [rest[0].id]: { end: rest[0].end, entry: 'y', at: 0 } } });
  assert.equal(startReview(d, day(5, 13)).segments, 0);
});

test("Claude's own notes folder counts toward the project the session was working on", () => {
  const notes = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', '-Users-me', 'memory');
  const d = dataWith([
    ...turn('s1', 'app', day(2, 9), 20, 'Build the thing'),
    { t: day(2, 9, 25), e: 'prompt', s: 's1', p: notes, n: 'memory', c: notes, x: 'yes push it' },
    { t: day(2, 9, 30), e: 'stop', s: 's1', p: notes },
    { t: day(2, 15), e: 'prompt', s: 's2', p: notes, n: 'memory', c: notes, x: 'tidy my notes' },
    { t: day(2, 15, 10), e: 'stop', s: 's2', p: notes },
  ]);
  startReview(d, NOW);
  const segs = Object.values(readDraft(d).segments);
  assert.equal(segs.find((s) => s.prompt === 'yes push it').project, 'app');
  assert.equal(segs.find((s) => s.prompt === 'tidy my notes').project, notes);
});

test('a folder and its later git remote are one project', () => {
  const d = dataWith([
    ...turn('s1', '/Users/me/shop', day(2, 9), 20, 'Before the remote'),
    { t: day(2, 11), e: 'prompt', s: 's2', p: 'github.com/acme/shop', n: 'shop', r: '/Users/me/shop', x: 'After the remote' },
    { t: day(2, 11, 20), e: 'stop', s: 's2', p: 'github.com/acme/shop' },
  ]);
  startReview(d, NOW);
  assert.deepEqual([...new Set(Object.values(readDraft(d).segments).map((s) => s.project))], ['github.com/acme/shop']);
});

test('projects with the same name are one project; renaming one place keeps it apart', () => {
  const d = dataWith([
    ...turn('s1', '/Users/me/web', day(2, 9), 20, 'Folder work'),
    ...turn('s2', 'github.com/acme/web', day(2, 11), 20, 'Repo work'),
  ]);
  startReview(d, NOW);
  assert.equal(classifierInput(d, NOW).projects.length, 1);
  const table = tableFor(d);
  assert.match(table, /share one tab/);
  assert.deepEqual([...new Set(buildRows(readDraft(d)).map((r) => r.project))], ['github.com/acme/web']);
  editReview(d, { action: 'rename_project', project: '/Users/me/web', name: 'Old Web' });
  const rows = buildRows(readDraft(d));
  assert.deepEqual(rows.map((r) => r.projectName).sort(), ['Old Web', 'Web']);
  editReview(d, { action: 'rename_project', project: 'Old Web', name: 'Web' });
  assert.deepEqual([...new Set(buildRows(readDraft(d)).map((r) => r.project))], ['github.com/acme/web']);
});

test('the review excludes live work and timesheet commands', () => {
  const d = dataWith([
    ...turn('s1', 'app', day(5, 11), 10, 'Real work'),
    { t: day(5, 11, 30), e: 'prompt', s: 's1', p: 'app', n: 'app', x: '/timesheet:submit' },
  ]);
  const r = startReview(d, day(5, 11, 31));
  assert.equal(r.segments, 1);
});

test('classifier output is validated: unknown ids ignored, missing segments fall back, secrets removed', () => {
  const d = dataWith([...turn('s1', 'app', day(2, 9), 20, 'A'), ...turn('s2', 'app', day(2, 13), 20, 'B')]);
  startReview(d, NOW);
  const [a] = classifierInput(d, NOW).projects[0].segments.map((s) => s.id);
  const r = saveClassification(d, { projects: [{ project: 'app', features: [
    { feature: 'f_unknown', title: 'Rotate key sk-abcdefghijklmnop1234 in `config.ts` now please today ok', description: 'Set password=hunter2. Then more. And more.', confidence: 'high', segments: [a, 's_nope'] },
  ] }] }, NOW);
  assert.deepEqual(r, { accepted: 1, remaining: 1 });
  tableFor(d);
  const rows = buildRows(readDraft(d));
  const t = rows.find((x) => x.segments[0].id === a);
  assert.doesNotMatch(t.title + t.description, /sk-abc|hunter2|`/);
  assert.ok(t.title.split(' ').length <= 8);
  assert.equal(t.description, 'Set password=[redacted]. Then more.');
  assert.ok(rows.some((x) => x.lowConfidence));
});

test('continuing a recent feature reuses its id', () => {
  const d = dataWith([...turn('s1', 'app', day(4, 9), 20, 'More CSV work')]);
  writeJsonAtomic(path.join(d, 'features.json'), { features: { f_old: { id: 'f_old', project: 'app', title: 'CSV export', description: 'x', lastDate: '2026-12-01' } } });
  startReview(d, NOW);
  const input = classifierInput(d, NOW);
  assert.equal(input.projects[0].recentFeatures[0].id, 'f_old');
  saveClassification(d, { projects: [{ project: 'app', features: [{ feature: 'f_old', title: 'CSV export', description: 'More.', confidence: 'high', segments: [input.projects[0].segments[0].id] }] }] }, NOW);
  assert.equal(buildRows(readDraft(d))[0].featureId, 'f_old');
});

test('acceptance 5: merge and split work and can be undone', () => {
  const d = dataWith([
    ...turn('s1', 'app', day(2, 9), 20, 'Task one'),
    ...turn('s1', 'app', day(2, 9, 25), 20, 'Task one more'),
    ...turn('s2', 'app', day(2, 13), 20, 'Task two'),
  ]);
  startReview(d, NOW);
  tableFor(d);
  const before = buildRows(readDraft(d)).map((r) => r.title);
  assert.equal(before.length, 2);

  editReview(d, { action: 'merge', rows: [1, 2] });
  assert.equal(buildRows(readDraft(d)).length, 1);
  editReview(d, { action: 'undo' });
  assert.deepEqual(buildRows(readDraft(d)).map((r) => r.title), before);

  assert.match(rowDetails(d, 1), /1\. 09:00–09:20[\s\S]*2\. 09:20–09:45/);
  editReview(d, { action: 'split', row: 1, groups: [{ pieces: [1], title: 'First part' }, { pieces: [2], title: 'Second part' }] });
  assert.deepEqual(buildRows(readDraft(d)).map((r) => r.title), ['First part', 'Second part', before[1]]);
  editReview(d, { action: 'undo' });
  assert.deepEqual(buildRows(readDraft(d)).map((r) => r.title), before);
});

test('set time, rename, describe, move, drop', () => {
  const d = dataWith([...turn('s1', 'app', day(2, 9), 20, 'Task one'), ...turn('s2', 'web', day(2, 13), 20, 'Task two')]);
  startReview(d, NOW);
  tableFor(d);
  editReview(d, { action: 'set_time', row: 1, minutes: 60 });
  editReview(d, { action: 'rename', row: 1, title: 'Better name' });
  editReview(d, { action: 'describe', row: 1, description: 'Did the thing.' });
  let rows = buildRows(readDraft(d));
  assert.deepEqual([rows[0].logMinutes, rows[0].title, rows[0].description], [60, 'Better name', 'Did the thing.']);
  editReview(d, { action: 'move', row: 1, project: 'web' });
  rows = buildRows(readDraft(d));
  assert.deepEqual(rows.map((r) => r.projectName), ['Web', 'Web']);
  assert.equal(rows.find((r) => r.title === 'Better name').logMinutes, 60);
  editReview(d, { action: 'drop', row: 1 });
  assert.equal(buildRows(readDraft(d)).length, 1);
  assert.throws(() => editReview(d, { action: 'merge', rows: [1, 9] }), /no row 9/);
});

test('table flags real time above wall-clock when sessions overlap', () => {
  const d = dataWith([...turn('s1', 'app', day(2, 9), 60, 'A'), ...turn('s2', 'web', day(2, 9, 30), 60, 'B')]);
  startReview(d, NOW);
  const table = tableFor(d);
  assert.match(table, /real 2h 00m/);
  assert.match(table, /more than the 1h 30m you actually worked/);
});

test('redaction', () => {
  assert.equal(redact('token: abc123 and ghp_aaaaaaaaaaaaaaaaaaaaaaaa'), 'token: [redacted] and [redacted]');
  assert.equal(redact('https://me:pw@host/x'), 'https://[redacted]@host/x');
  assert.equal(redact('/Users/me/Desktop/some-long-folder-name/file.ts'), '/Users/me/Desktop/some-long-folder-name/file.ts');
  assert.equal(cleanTitle('one two three four five six seven eight nine'), 'one two three four five six seven eight');
  assert.equal(cleanDescription('A. B. C.'), 'A. B.');
});

test('MCP server: initialize, list tools, call a tool', async () => {
  const d = dataWith([...turn('s1', 'app', day(2, 9), 20, 'Task')]);
  const server = fileURLToPath(new URL('../plugins/timesheet/scripts/server.mjs', import.meta.url));
  const child = spawn(process.execPath, [server], { env: { ...process.env, CLAUDE_PLUGIN_DATA: d } });
  const replies = [];
  let buf = '';
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { replies.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
  });
  const msgs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'review_start', arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'review_edit', arguments: { action: 'undo' } } },
  ];
  for (const m of msgs) child.stdin.write(JSON.stringify(m) + '\n');
  child.stdin.end();
  await new Promise((r) => child.on('close', r));
  const byId = Object.fromEntries(replies.map((r) => [r.id, r]));
  assert.equal(byId[1].result.protocolVersion, '2025-06-18');
  assert.ok(byId[2].result.tools.some((t) => t.name === 'review_edit'));
  assert.match(byId[3].result.content[0].text, /Review started: 1 pieces/);
  assert.equal(byId[4].result.isError, true);
});

const nov = (d, h, m = 0) => new Date(2026, 10, d, h, m).getTime();

test('days off: parsed from plain names', async () => {
  const { parseDays, describeDays } = await import('../plugins/timesheet/lib/days-off.mjs');
  assert.deepEqual(parseDays(['Saturday', 'sun']), [6, 0]);
  assert.deepEqual(parseDays('friday, saturday'), [5, 6]);
  assert.deepEqual(parseDays([]), []);
  assert.equal(describeDays([]), 'none (you work every day)');
  assert.throws(() => parseDays(['funday']), /not a day/);
});

test('days off: asked once, weekend rows flagged, and a row can move to another day', async () => {
  const { saveDaysOff } = await import('../plugins/timesheet/lib/days-off.mjs');
  const d = dataWith([
    ...turn('s1', 'app', nov(27, 9), 30, 'Build export'),
    ...turn('s2', 'app', nov(28, 10), 40, 'Build export more'),
  ]);
  startReview(d, nov(30, 12));
  const input = classifierInput(d, nov(30, 12));
  const ids = input.projects[0].segments.map((s) => s.id);
  saveClassification(d, { projects: [{ features: [{ feature: 'new', title: 'CSV export', description: 'Export.', confidence: 'high', segments: ids }] }] }, nov(30, 12));
  assert.match(tableFor(d), /days off are not set/);

  saveDaysOff(d, [6, 0]);
  const table = tableFor(d);
  assert.match(table, /Sat, 28 Nov 2026\*\* · day off/);
  assert.match(table, /Work on a day off:\*\* row 2\./);
  assert.doesNotMatch(table, /not set/);

  assert.throws(() => editReview(d, { action: 'move_date', row: 2, date: '2099-01-01' }), /future/);
  assert.throws(() => editReview(d, { action: 'move_date', row: 2, date: 'friday' }), /as a date/);
  editReview(d, { action: 'move_date', row: 2, date: '2026-11-27' });
  let rows = buildRows(readDraft(d));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].date, '2026-11-27');
  assert.equal(rows[0].realMs, 70 * MIN);
  assert.doesNotMatch(tableFor(d), /day off/);

  editReview(d, { action: 'undo' });
  rows = buildRows(readDraft(d));
  assert.deepEqual(rows.map((r) => r.date), ['2026-11-27', '2026-11-28']);
});

test('add work done outside Claude Code; a new project needs the user to agree first', () => {
  const d = dataWith(turn('s1', 'app', nov(26, 9), 30, 'Build export'));
  startReview(d, nov(30, 12));
  tableFor(d);
  editReview(d, { action: 'add', project: 'App', date: '2026-11-26', minutes: 45, title: 'Client call about export', description: 'Walked the client through the export flow.' });
  let rows = buildRows(readDraft(d));
  const call = rows.find((r) => r.title === 'Client call about export');
  assert.deepEqual([call.projectName, call.date, call.logMinutes, call.realMs], ['App', '2026-11-26', 45, 45 * MIN]);

  assert.throws(() => editReview(d, { action: 'add', project: 'Client Meetings', date: '2026-11-26', minutes: 30, title: 'Call' }), /isn't a project yet/);
  assert.throws(() => editReview(d, { action: 'move', row: 1, project: 'Client Meetings' }), /isn't a project yet/);
  assert.throws(() => editReview(d, { action: 'add', project: 'App', date: '2099-01-01', minutes: 30, title: 'Later' }), /future/);
  editReview(d, { action: 'add', project: 'Client Meetings', new_project: true, date: '2026-11-26', minutes: 30, title: 'Call' });
  assert.match(tableFor(d), /\| Client Meetings \| added in this review \|/);
  editReview(d, { action: 'undo' });
  rows = buildRows(readDraft(d));
  assert.equal(rows.some((r) => r.title === 'Call'), false);
});

test('weekdays with no work are asked about once; days off are not', async () => {
  const { saveDaysOff, saveDayLabels } = await import('../plugins/timesheet/lib/days-off.mjs');
  const today = localDate(Date.now());
  const [y, m, dd] = today.split('-').map(Number);
  const back = (n, h = 10) => new Date(y, m - 1, dd - n, h).getTime();
  const d = dataWith([...turn('s1', 'app', back(9), 30, 'Old task'), ...turn('s1', 'app', back(1), 30, 'Recent task')]);
  saveDaysOff(d, []);
  startReview(d, Date.now());
  const quiet = tableFor(d).match(/No work recorded on:\*\* ([^.]+)\./)[1].split('; ');
  assert.equal(quiet.length, 7);
  saveDaysOff(d, [0, 1, 2, 3, 4, 5, 6]);
  assert.doesNotMatch(tableFor(d), /No work recorded/);
  saveDaysOff(d, []);
  const dates = Array.from({ length: 7 }, (_, i) => localDate(back(8 - i)));
  saveDayLabels(d, dates.map((date, i) => ({ date, kind: i === 0 ? 'leave' : 'none' })));
  assert.doesNotMatch(tableFor(d), /No work recorded/);
});

test('status line flag: review needed when finished days have unsubmitted work', async () => {
  const { refreshReviewFlag } = await import('../plugins/timesheet/lib/review-flag.mjs');
  const now = Date.now();
  const d = dataWith(turn('s1', 'app', now - 26 * 3600000, 30, 'Yesterday work'));
  assert.equal(refreshReviewFlag(d, now).needed, true);
  const fresh = dataWith(turn('s1', 'app', now - 40 * MIN, 10, 'Today work'));
  assert.equal(refreshReviewFlag(fresh, now).needed, false);
  const own = dataWith(turn('s1', 'app', now - 26 * 3600000, 2, '/timesheet:status'));
  assert.equal(refreshReviewFlag(own, now).needed, false);
});

test('a long wait on a permission prompt is not counted; the turn carries on from the answer', () => {
  const evs = [
    { t: day(2, 10), e: 'prompt', s: 'a', p: 'p', n: 'p', x: 'Deploy it' },
    { t: day(2, 10, 5), e: 'wait', s: 'a', p: 'p' },
    { t: day(2, 11, 5), e: 'beat', s: 'a', p: 'p', f: 'deploy.sh' },
    { t: day(2, 11, 10), e: 'stop', s: 'a', p: 'p', m: 'Deployed.' },
  ];
  const segs = deriveSegments(evs, { now: NOW });
  assert.deepEqual(segs.map((s) => [(s.end - s.start) / MIN, s.cont]), [[5, false], [5, true]]);
  assert.equal(segs[1].reply, 'Deployed.');
  assert.deepEqual(segs[1].files, ['deploy.sh']);
  const d = dataWith(evs);
  startReview(d, NOW);
  assert.match(classifierInput(d, NOW).projects[0].segments[1].prompt, /^\(continued after a long wait\) Deploy it/);
});

test('a short wait on a permission prompt counts as work', () => {
  const segs = deriveSegments([
    { t: day(2, 10), e: 'prompt', s: 'a', p: 'p', n: 'p', x: 'Deploy it' },
    { t: day(2, 10, 5), e: 'wait', s: 'a', p: 'p' },
    { t: day(2, 10, 8), e: 'beat', s: 'a', p: 'p' },
    { t: day(2, 10, 10), e: 'stop', s: 'a', p: 'p' },
  ], { now: NOW });
  assert.deepEqual(segs.map((s) => (s.end - s.start) / MIN), [10]);
});

test('a wait that is never answered ends the turn where the wait began', () => {
  const segs = deriveSegments([
    { t: day(2, 10), e: 'prompt', s: 'a', p: 'p', n: 'p', x: 'Deploy it' },
    { t: day(2, 10, 5), e: 'wait', s: 'a', p: 'p' },
  ], { now: NOW });
  assert.deepEqual(segs.map((s) => [(s.end - s.start) / MIN, s.live]), [[5, false]]);
});

test('prompts Claude Code sends by itself extend the turn before them instead of becoming work of their own', () => {
  const evs = [
    ...turn('a', 'p', day(2, 10), 5, 'Build the page'),
    { t: day(2, 10, 7), e: 'prompt', s: 'a', p: 'p', n: 'p', x: '<agent-message from="x">\n[Subagent hand-back] report' },
    { t: day(2, 10, 12), e: 'stop', s: 'a', p: 'p', m: 'Page built.' },
    { t: day(2, 15), e: 'prompt', s: 'a', p: 'p', n: 'p', a: 1, x: '' },
    { t: day(2, 15, 3), e: 'stop', s: 'a', p: 'p' },
  ];
  const segs = deriveSegments(evs, { now: NOW });
  assert.deepEqual(segs.map((s) => [s.prompt, (s.end - s.start) / MIN, s.auto]), [['Build the page', 12, false], ['', 3, true]]);
  assert.equal(segs[0].reply, 'Page built.');
  const d = dataWith(evs);
  startReview(d, NOW);
  assert.match(classifierInput(d, NOW).projects[0].segments[1].prompt, /no prompt typed/);
});

test('the classifier gets the reply and edited files, with secrets removed', () => {
  const d = dataWith([
    { t: day(2, 10), e: 'prompt', s: 'a', p: 'app', n: 'app', x: 'yes' },
    { t: day(2, 10, 2), e: 'beat', s: 'a', p: 'app', f: 'src/tax.js' },
    { t: day(2, 10, 9), e: 'stop', s: 'a', p: 'app', m: 'Fixed tax rounding. token=abcd1234secretvalue' },
  ]);
  startReview(d, NOW);
  const [seg] = classifierInput(d, NOW).projects[0].segments;
  assert.deepEqual(seg.files, ['src/tax.js']);
  assert.match(seg.reply, /^Fixed tax rounding/);
  assert.doesNotMatch(seg.reply, /abcd1234secretvalue/);
});

test('two features saved with the same title in one project become one row', () => {
  const d = dataWith([...turn('s1', 'app', day(2, 9), 20, 'Export work'), ...turn('s2', 'app', day(2, 14), 20, 'More export work')]);
  startReview(d, NOW);
  const ids = classifierInput(d, NOW).projects[0].segments.map((s) => s.id);
  saveClassification(d, { projects: [{ project: 'app', features: [
    { feature: 'new', title: 'Add CSV export', description: 'Added export.', confidence: 'high', segments: [ids[0]] },
    { feature: 'new', title: 'add csv export', description: 'Added headers.', confidence: 'high', segments: [ids[1]] },
  ] }] }, NOW);
  const rows = buildRows(readDraft(d));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].realMs, 40 * MIN);
});

test('a review can be limited to some days; the rest stays pending', () => {
  const d = dataWith([...turn('s1', 'app', day(1, 9), 20, 'Day one work'), ...turn('s2', 'app', day(3, 9), 20, 'Day three work')]);
  const r = startReview(d, NOW, new Set(), { from: '2026-12-03', to: '2026-12-03' });
  assert.equal(r.segments, 1);
  assert.deepEqual(r.outside, { segments: 1, days: 1 });
  const table = tableFor(d);
  assert.match(table, /Day three work/);
  assert.doesNotMatch(table, /Day one work/);
  assert.equal(startReview(d, NOW).segments, 2);
});

test('parallel sessions: the table asks, scale_day shares the day total, keep stops the question', () => {
  const d = dataWith([
    ...turn('s1', 'app', day(2, 9), 120, 'Build the report page'),
    ...turn('s2', 'app', day(2, 9), 60, 'Fix the login test'),
  ]);
  startReview(d, NOW);
  const ids = classifierInput(d, NOW).projects[0].segments.map((s) => s.id);
  saveClassification(d, { projects: [{ project: 'app', features: [
    { feature: 'new', title: 'Report page', description: 'Built it.', confidence: 'high', segments: [ids[0]] },
    { feature: 'new', title: 'Login test', description: 'Fixed it.', confidence: 'high', segments: [ids[1]] },
  ] }] }, NOW);
  assert.match(tableFor(d), /Parallel sessions on Wed, 2 Dec 2026:\*\* 3h 00m would be logged, but the day's work spans 2h 00m/);
  const kept = editReview(d, { action: 'keep', date: '2026-12-02' });
  assert.doesNotMatch(kept, /Parallel sessions on/);
  editReview(d, { action: 'undo' });
  const scaled = editReview(d, { action: 'scale_day', date: '2026-12-02', minutes: 120 });
  assert.doesNotMatch(scaled, /Parallel sessions on/);
  assert.deepEqual(buildRows(readDraft(d)).map((r) => r.logMinutes).sort((a, b) => a - b), [45, 75]);
  assert.throws(() => editReview(d, { action: 'scale_day', date: '2026-12-02', minutes: 15 }), /between/);
});

test('reviewing fewer days than an unfinished review asks first, and changes nothing until the user chooses', () => {
  const d = dataWith([...turn('s1', 'app', day(1, 9), 20, 'Day one work'), ...turn('s2', 'app', day(3, 9), 20, 'Day three work')]);
  startReview(d, NOW);
  tableFor(d);
  const scope = { from: '2026-12-03', to: '2026-12-03' };
  assert.equal(startReview(d, NOW, new Set(), scope).blocked, undefined);
  startReview(d, NOW);
  editReview(d, { action: 'set_time', row: 1, minutes: 90 });
  const before = JSON.stringify(readDraft(d));
  const r = startReview(d, NOW, new Set(), scope);
  assert.deepEqual([r.blocked, r.days], [true, ['2026-12-01']]);
  assert.equal(JSON.stringify(readDraft(d)), before);
  assert.equal(startReview(d, NOW).segments, 2);
  assert.equal(buildRows(readDraft(d))[0].logMinutes, 90);
  assert.equal(startReview(d, NOW, new Set(), { ...scope, narrow: true }).segments, 1);
});

test('a row that looks personal blocks the submit until the user keeps or drops it', async () => {
  const { submitReview } = await import('../plugins/timesheet/lib/submit.mjs');
  const d = dataWith([...turn('s1', 'app', day(2, 9), 20, 'Fix login'), ...turn('s2', 'app', day(2, 14), 20, 'Find a restaurant')]);
  startReview(d, NOW);
  const ids = classifierInput(d, NOW).projects[0].segments.map((s) => s.id);
  saveClassification(d, { projects: [{ project: 'app', features: [
    { feature: 'new', title: 'Fix login', description: 'Fixed it.', confidence: 'high', segments: [ids[0]] },
    { feature: 'new', title: 'Restaurant search', description: 'Looked for one.', confidence: 'high', segments: [ids[1]], personal: true },
  ] }] }, NOW);
  const fetchImpl = () => { throw new Error('Google must not be called'); };
  await assert.rejects(submitReview(d, { fetchImpl }), /row 2 looks personal/);
  editReview(d, { action: 'drop', row: 2 });
  await assert.rejects(submitReview(d, { fetchImpl }), (err) => !/personal/.test(err.message));
});
