import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readState, readSubmitted, readUnmatched, writeJsonAtomic } from '../plugins/timesheet/lib/store.mjs';
import { pendingSegments } from '../plugins/timesheet/lib/pending.mjs';
import { runSync, applyJournal, claimSync } from '../plugins/timesheet/lib/sync.mjs';
import { parseCsv, formatCsv, readSheet, sheetRows } from '../plugins/timesheet/lib/csv.mjs';
import zlib from 'node:zlib';
import { discoverProjects } from '../plugins/timesheet/lib/discover.mjs';
import { exportFile } from '../plugins/timesheet/lib/sheet-file.mjs';
import { addRow, editRow, listRows, standup, exportData, EntryError } from '../plugins/timesheet/lib/entries.mjs';
import { purgeOldLogs } from '../plugins/timesheet/lib/purge.mjs';
import { listEventDates } from '../plugins/timesheet/lib/events.mjs';
import { HOME, MIN, project, dataDir, dataWith, turn } from './helpers.mjs';

const NOW = new Date(2026, 11, 3, 18).getTime();
const at = (h, m = 0, day = 3) => new Date(2026, 11, day, h, m).getTime();
const csv = (root, month = '2026-12') => fs.readFileSync(path.join(root, '.timesheet', `${month}.csv`), 'utf8');
const rows = (data, root, month = '2026-12') => sheetRows(readSheet(data, root, month));

// A stand-in for the model: one feature per project holding all of that project's segments.
const onePerProject = (extra = {}) => async (input) => ({
  projects: input.projects.map((p) => ({
    project: p.project,
    features: [{ feature: p.features[0]?.id || 'new', title: `Work on ${p.name}`, description: `Did ${p.segments.length} things.`, type: 'feature', confidence: 'high', segments: p.segments.map((s) => s.id), ...extra }],
  })),
});

test('csv: commas, quotes and line breaks survive a round trip', () => {
  const table = [['Date', 'Title'], ['2026-12-03', 'Fix "tax", rounding\nand totals']];
  assert.deepEqual(parseCsv(formatCsv(table)), table);
  assert.deepEqual(parseCsv('﻿a,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']]);
});

test('work from one general session lands in the sheet of each project whose files it touched', async () => {
  const shop = project('shop');
  const docs = project('client-docs');
  const data = dataWith([
    ...turn('u1', '', at(10), 40, 'fix the cart total', { edits: { [shop]: ['src/cart.js'] }, reply: 'Fixed the cart total.' }),
    ...turn('u1', '', at(10, 41), 5, 'thanks, explain what changed'),
    ...turn('u1', '', at(11), 30, 'update the brief', { edits: { [docs]: ['brief.md'] }, reads: { [shop]: 1 } }),
  ]);
  const r = await runSync(data, { now: NOW, classify: onePerProject() });
  assert.equal(r.ok, true);
  assert.equal(r.rows, 2);
  const [a] = rows(data, shop);
  assert.deepEqual([a.date, a.title, a.type, a.real, a.logged], ['2026-12-03', 'Work on Shop', 'Feature', 0.77, 1]);
  assert.equal(rows(data, docs)[0].logged, 0.5);
  assert.equal(fs.readFileSync(path.join(shop, '.timesheet', '.gitignore'), 'utf8'), '*\n');
  assert.deepEqual(Object.keys(readState(data).projects).sort(), [docs, shop].sort());
  assert.equal(pendingSegments(data, NOW).length, 0);
  assert.equal((await runSync(data, { now: NOW, classify: async () => { throw new Error('must not be called'); } })).rows, 0);
});

test('more work on a feature the same day grows its row and rewrites the description; hand edits and extra columns stay', async () => {
  const shop = project('shop');
  const data = dataWith(turn('a', shop, at(9), 50, 'build export', { edits: { [shop]: ['a.js'] } }));
  await runSync(data, { now: at(10), classify: onePerProject() });
  const file = path.join(shop, '.timesheet', '2026-12.csv');
  const table = parseCsv(fs.readFileSync(file, 'utf8'));
  table[0].push('Notes');
  table[1][table[0].indexOf('Logged hours')] = '2.00';
  table[1].push('billed');
  fs.writeFileSync(file, formatCsv(table));
  for (const ev of turn('b', shop, at(14), 20, 'add a header row', { edits: { [shop]: ['a.js'] } })) {
    fs.appendFileSync(path.join(data, 'events', '2026-12-03.jsonl'), JSON.stringify({ v: 2, ...ev }) + '\n');
  }
  let seen;
  await runSync(data, { now: NOW, classify: async (input) => { seen = input; return onePerProject()(input); } });
  assert.equal(seen.projects[0].features[0].lastDate, '2026-12-03');
  const all = rows(data, shop);
  assert.equal(all.length, 1);
  assert.deepEqual([all[0].real, all[0].logged, all[0].description], [1.16, 2.25, 'Did 1 things.']);
  assert.match(csv(shop), /Notes/);
  assert.match(csv(shop), /billed/);
});

test('talk that matches no project is written nowhere, listed as left out, and not asked about again', async () => {
  const shop = project('shop');
  const data = dataWith([
    ...turn('u', '', at(9), 10, 'what is a good pasta recipe'),
    ...turn('v', shop, at(10), 30, 'refactor cart', { edits: { [shop]: ['cart.js'] } }),
  ]);
  let unassigned;
  await runSync(data, { now: NOW, classify: async (input) => { unassigned = input.unassigned; return onePerProject()(input); } });
  assert.equal(unassigned.length, 1);
  assert.equal(fs.existsSync(path.join(HOME, '.timesheet')), false);
  assert.deepEqual(readUnmatched(data).map((u) => [u.minutes, u.text]), [[10, 'what is a good pasta recipe']]);
  assert.equal(pendingSegments(data, NOW).length, 0);
});

test('unassigned talk the model places in a project goes into that project', async () => {
  const shop = project('shop');
  const data = dataWith([
    ...turn('v', shop, at(9), 40, 'refactor cart', { edits: { [shop]: ['cart.js'] } }),
    ...turn('u', '', at(11), 45, 'plan the shop checkout rewrite'),
  ]);
  await runSync(data, { now: NOW, classify: async (input) => ({
    projects: [{ project: input.projects[0].project, features: [
      { feature: 'new', title: 'Refactor cart', description: 'Refactored the cart.', type: 'enhancement', confidence: 'high', segments: input.projects[0].segments.map((s) => s.id) },
      { feature: 'new', title: 'Plan checkout rewrite', description: 'Planned the rewrite.', type: 'other', confidence: 'high', segments: input.unassigned.map((s) => s.id) },
    ] }],
  }) });
  assert.deepEqual(rows(data, shop).map((r) => [r.title, r.type, r.logged]), [['Refactor cart', 'Enhancement', 0.75], ['Plan checkout rewrite', 'Other', 0.75]]);
  assert.equal(readUnmatched(data).length, 0);
});

test('a failed grouping run writes nothing and loses nothing; project work the model skips still gets a row', async () => {
  const shop = project('shop');
  const data = dataWith(turn('a', shop, at(9), 30, 'Fix the login redirect', { edits: { [shop]: ['a.js'] } }));
  const bad = await runSync(data, { now: NOW, classify: async () => { throw new Error('no network'); } });
  assert.deepEqual([bad.ok, bad.reason], [false, 'grouping']);
  assert.equal(pendingSegments(data, NOW).length, 1);
  assert.equal(claimSync(data, NOW + MIN * 5), false);
  assert.equal(claimSync(data, NOW + MIN * 16), true);
  const ok = await runSync(data, { now: NOW, classify: async () => ({ projects: [] }) });
  assert.equal(ok.rows, 1);
  assert.equal(rows(data, shop)[0].title, 'Fix the login redirect');
});

test('an interrupted write is finished once, with no duplicate rows', async () => {
  const shop = project('shop');
  const data = dataWith(turn('a', shop, at(9), 30, 'x', { edits: { [shop]: ['a.js'] } }));
  const [seg] = pendingSegments(data, NOW);
  const journal = { createdAt: NOW, writes: [{ root: shop, month: '2026-12', id: 'f_1-2026-12-03', fields: { date: '2026-12-03', title: 'T', description: 'D', type: 'Feature', real: 0.5, logged: 0.5 } }], segments: [{ id: seg.id, end: seg.end, entry: 'f_1-2026-12-03' }], features: {}, unmatched: [] };
  writeJsonAtomic(path.join(data, 'sync-journal.json'), journal);
  assert.equal(applyJournal(data), 1);
  writeJsonAtomic(path.join(data, 'sync-journal.json'), journal);
  applyJournal(data);
  assert.equal(rows(data, shop).length, 1);
  assert.equal(rows(data, shop)[0].real, 0.5);
  assert.equal(pendingSegments(data, NOW).length, 0);
});

test('a sheet deleted from the project folder comes back with its earlier rows on the next write', async () => {
  const shop = project('shop');
  const data = dataWith(turn('a', shop, at(9), 30, 'first', { edits: { [shop]: ['a.js'] } }));
  await runSync(data, { now: at(10), classify: onePerProject() });
  fs.rmSync(path.join(shop, '.timesheet'), { recursive: true });
  addRow(data, { project: shop, date: '2026-12-03', minutes: 60, title: 'Client call' }, { now: NOW, cwd: HOME });
  assert.deepEqual(rows(data, shop).map((r) => r.title), ['Work on Shop', 'Client call']);
  assert.match(csv(shop), /Client call/);
});

test('a background run leaves a session still in use alone and takes one that has ended', async () => {
  const shop = project('shop');
  const events = [
    ...turn('open', shop, NOW - 20 * MIN, 5, 'still working', { edits: { [shop]: ['a.js'] } }),
    ...turn('closed', shop, NOW - 15 * MIN, 5, 'done here', { edits: { [shop]: ['b.js'] } }),
    { t: NOW - 9 * MIN, e: 'end', s: 'closed', p: shop },
  ];
  const data = dataWith(events);
  assert.deepEqual(pendingSegments(data, NOW, { settledOnly: true }).map((s) => s.session), ['closed']);
  assert.equal(pendingSegments(data, NOW).length, 2);
});

test('background runs start at most once an hour after one that grouped work', async () => {
  const shop = project('shop');
  const data = dataWith(turn('a', shop, at(9), 30, 'x', { edits: { [shop]: ['a.js'] } }));
  assert.equal(claimSync(data, NOW), true);
  assert.equal(claimSync(data, NOW + 1000), false);
  await runSync(data, { now: NOW, classify: onePerProject() });
  assert.equal(claimSync(data, NOW + 30 * MIN), false);
  assert.equal(claimSync(data, NOW + 61 * MIN), true);
});

test('rows the model marks personal are written with a mark; entries can be added, changed, moved and removed', async () => {
  const shop = project('shop');
  const docs = project('docs');
  const data = dataWith(turn('a', shop, at(9), 30, 'book a flight', { edits: { [shop]: ['a.js'] } }));
  await runSync(data, { now: NOW, classify: onePerProject({ personal: true }) });
  const [row] = listRows(data, { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(row.check, 'personal?');
  assert.equal(exportData(data, '2026-12').toCheck.length, 1);
  assert.match(editRow(data, { entry: row.id, keep: true, minutes: 90, title: 'Fix flight search' }, { now: NOW }), /logged time 30m → 1h 30m/);
  assert.equal(exportData(data, '2026-12').toCheck.length, 0);
  assert.match(addRow(data, { project: docs, minutes: 45, title: 'Client call', date: '2026-12-02' }, { now: NOW, cwd: HOME }), /Added “Client call” to Docs/);
  assert.throws(() => addRow(data, { project: 'nope', minutes: 45, title: 'x' }, { now: NOW, cwd: HOME }), EntryError);
  assert.match(editRow(data, { entry: row.id, move: 'docs' }, { now: NOW, cwd: HOME }), /Moved .* to Docs/);
  assert.equal(rows(data, shop).length, 0);
  assert.deepEqual(rows(data, docs).map((r) => r.title), ['Client call', 'Fix flight search']);
  assert.match(standup(data, { now: NOW }), /Yesterday, Wed,? 2 Dec 2026[\s\S]*Client call \(45m\)[\s\S]*Today so far[\s\S]*Fix flight search \(1h 30m\)/);
  const out = exportData(data, '2026-12');
  assert.deepEqual(out.projects, [{ tab: 'Docs', entries: 2, loggedHours: 2.25 }]);
  assert.deepEqual(out.sheets.map((t) => [t.title, t.values.length]), [['Summary', 33], ['Docs', 33]]);
  assert.deepEqual(out.sheets[1].values[3].slice(0, 2), ['2026-12-02', 'Client call']);
  assert.equal(out.sheets[0].values[3][1], "=SUMIF('Docs'!$A$3:$A$33,$A4,'Docs'!$E$3:$E$33)");
  assert.equal(out.sheets[1].values[1][4], '=SUM(E3:E33)');
  const file = exportFile(out);
  assert.equal(file.readUInt32LE(0), 0x04034b50);
  const sheet2 = unzip(file)['xl/worksheets/sheet2.xml'];
  assert.match(sheet2, /<c r="A4" s="\d+"><v>46358<\/v><\/c><c r="B4" s="\d+" t="inlineStr"><is><t xml:space="preserve">Client call<\/t>/);
  assert.match(sheet2, /<col min="6" max="6" [^>]*hidden="1"/);
  assert.match(sheet2, /state="frozen"/);
  assert.equal(sheet2.match(/<cfRule /g).length, 4);
  assert.match(unzip(file)['xl/workbook.xml'], /<sheet name="Summary" sheetId="1"[^>]*\/><sheet name="Docs" sheetId="2"/);
  assert.equal(exportData(data, '2026-12', { skip: [row.id] }).projects[0].entries, 1);
  assert.match(editRow(data, { entry: row.id, remove: true }, { now: NOW }), /Removed/);
  assert.equal(rows(data, docs).length, 1);
});

test('old logs are deleted only once everything in them is written', async () => {
  const shop = project('shop');
  const data = dataWith([
    ...turn('a', shop, new Date(2026, 9, 1, 10).getTime(), 30, 'old', { edits: { [shop]: ['a.js'] } }),
    ...turn('b', shop, at(9), 30, 'recent', { edits: { [shop]: ['a.js'] } }),
  ]);
  assert.deepEqual(purgeOldLogs(data, NOW, { force: true }).deleted, []);
  await runSync(data, { now: NOW, classify: onePerProject() });
  assert.deepEqual(listEventDates(data), ['2026-12-03']);
  assert.equal(rows(data, shop, '2026-10').length, 1);
  assert.ok(Object.keys(readSubmitted(data).segments).length >= 1);
});

test('unrelated small tasks of a day share one row whose title and description list them', async () => {
  const shop = project('shop');
  const data = dataWith(turn('a', shop, at(9), 10, 'fix the readme typo', { edits: { [shop]: ['README.md'] } }));
  const small = (title, description) => async (input) => ({
    projects: input.projects.map((p) => ({
      project: p.project,
      features: [{ feature: p.features.find((f) => f.small)?.id || 'new', small: true, title, description, type: 'other', confidence: 'high', segments: p.segments.map((x) => x.id) }],
    })),
  });
  await runSync(data, { now: at(10), classify: small('Fix README typo', 'Fixed a typo in the README.') });
  assert.deepEqual(rows(data, shop).map((r) => [r.title, r.logged]), [['Fix README typo', 0.25]]);
  for (const ev of turn('b', shop, at(14), 5, 'bump the lint version', { edits: { [shop]: ['package.json'] } })) {
    fs.appendFileSync(path.join(data, 'events', '2026-12-03.jsonl'), JSON.stringify({ v: 2, ...ev }) + '\n');
  }
  let seen;
  const list = 'Fix README typo, update lint version';
  await runSync(data, { now: NOW, classify: async (input) => { seen = input; return small(list, 'Fixed a typo in the README, updated the lint version.')(input); } });
  assert.equal(seen.projects[0].features[0].small, true);
  const all = rows(data, shop);
  assert.equal(all.length, 1);
  assert.deepEqual([all[0].title, all[0].description, all[0].real, all[0].logged], [list, 'Fixed a typo in the README, updated the lint version.', 0.25, 0.25]);
});

test('after a reinstall, projects are found again from their .timesheet folders and an old month still exports', async () => {
  const shop = project('reinstalled-shop');
  const old = dataDir();
  addRow(old, { project: shop, minutes: 90, title: 'December work', date: '2026-12-02' }, { now: NOW, cwd: shop });
  const tab = { tab: 'Reinstalled Shop', entries: 1, loggedHours: 1.5 };
  const fresh = dataDir();
  assert.deepEqual(exportData(fresh, '2026-12').projects, []);
  assert.ok(discoverProjects(fresh).includes('Reinstalled Shop'));
  assert.deepEqual(exportData(fresh, '2026-12').projects.filter((p) => p.tab === tab.tab), [tab]);
  assert.deepEqual(discoverProjects(fresh), []);
  const third = dataDir();
  assert.deepEqual(discoverProjects(third, { cwd: path.join(shop, 'src'), deep: false }), ['Reinstalled Shop']);
});

// Reads the files back out of a zip written by lib/xlsx.mjs.
function unzip(buf) {
  const out = {};
  for (let at = 0; buf.readUInt32LE(at) === 0x04034b50;) {
    const size = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26);
    const name = buf.toString('utf8', at + 30, at + 30 + nameLen);
    const start = at + 30 + nameLen + buf.readUInt16LE(at + 28);
    out[name] = zlib.inflateRawSync(buf.subarray(start, start + size)).toString('utf8');
    at = start + size;
  }
  return out;
}
