import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { updateState, writeJsonAtomic, readDraft } from '../plugins/timesheet/lib/store.mjs';
import {
  startReview, classifierInput, saveClassification, tableFor, editReview, buildRows,
} from '../plugins/timesheet/lib/review.mjs';
import { localDate } from '../plugins/timesheet/lib/time.mjs';

const MIN = 60000;
const day = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const NOW = day(5, 12);

function dataWith(events, { known = {}, features = {} } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-sc-'));
  updateState(dataDir, (s) => { s.tracking = true; s.renames = known; });
  writeJsonAtomic(path.join(dataDir, 'features.json'), { features });
  fs.mkdirSync(path.join(dataDir, 'events'));
  for (const ev of events) {
    fs.appendFileSync(path.join(dataDir, 'events', `${localDate(ev.t)}.jsonl`), JSON.stringify({ v: 1, ...ev }) + '\n');
  }
  return dataDir;
}
const turn = (s, p, t, mins, x) => [{ t, e: 'prompt', s, p, n: p, x }, { t: t + mins * MIN, e: 'stop', s, p }];
const ACME = { acme: 'Acme' };
const TAX = { f_tax: { id: 'f_tax', project: 'acme', title: 'Checkout tax fix', description: 'Fixed tax.', lastDate: '2026-12-01' } };
const segIds = (input, project) => input.projects.find((p) => p.project === project).segments.map((s) => s.id);
const save = (d, projects) => saveClassification(d, { projects }, NOW);
const feat = (segments, extra = {}) => ({ feature: 'new', title: 'Work', description: 'Did work.', confidence: 'high', segments, ...extra });

test('a small task in a new project is suggested for an existing project and folds into the related feature', () => {
  const d = dataWith([
    ...turn('s1', 'acme', day(2, 9), 60, 'Fix tax rounding in checkout'),
    ...turn('s2', 'shop-web', day(2, 14), 12, 'Fix the tax label on the checkout page'),
  ], { known: ACME, features: TAX });
  startReview(d, NOW);
  const input = classifierInput(d, NOW);
  assert.equal(input.projects[0].project, 'acme', 'projects already in the sheet come first');
  assert.equal(input.projects.find((p) => p.project === 'shop-web').new, true);
  save(d, [
    { project: 'acme', features: [feat(segIds(input, 'acme'), { feature: 'f_tax', title: 'Checkout tax fix' })] },
    { project: 'shop-web', features: [feat(segIds(input, 'shop-web'), { title: 'Tax label fix', belongsTo: 'acme', partOf: 'f_tax' })] },
  ]);
  const table = tableFor(d);
  assert.match(table, /Shop Web \(looks like part of Acme, see below\)/);
  assert.match(table, /Shop Web \(row \d\) looks like part of Acme\. row \d \(12m\) would go into “Checkout tax fix”/);
  const out = editReview(d, { action: 'join' });
  assert.match(out, /Joined Shop Web into Acme/);
  assert.match(out, /“Tax label fix” \(12m\) went into “Checkout tax fix”/);
  const rows = buildRows(readDraft(d));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].featureId, 'f_tax');
  assert.equal(rows[0].projectName, 'Acme');
  assert.doesNotMatch(out, /Looks like part of another project/);
  editReview(d, { action: 'undo' });
  assert.match(tableFor(d), /Looks like part of another project/);
});

test('a new project is suggested even when nothing of the target project is in this review', () => {
  const d = dataWith([...turn('s2', 'shop-web', day(2, 14), 10, 'Tax label tweak')], { known: ACME, features: TAX });
  startReview(d, NOW);
  const input = classifierInput(d, NOW);
  assert.deepEqual(input.otherProjects, [{ project: 'acme', name: 'Acme', features: [{ id: 'f_tax', title: 'Checkout tax fix' }] }]);
  save(d, [{ project: 'shop-web', features: [feat(segIds(input, 'shop-web'), { belongsTo: 'acme', partOf: 'f_tax' })] }]);
  tableFor(d);
  editReview(d, { action: 'join' });
  const [row] = buildRows(readDraft(d));
  assert.deepEqual([row.featureId, row.title, row.projectName], ['f_tax', 'Checkout tax fix', 'Acme']);
});

test('bigger work joins the project as its own row unless it is the same work', () => {
  const d = dataWith([
    ...turn('s1', 'acme', day(2, 9), 60, 'Tax work'),
    ...turn('s2', 'shop-web', day(2, 13), 50, 'New storefront banner'),
    ...turn('s3', 'shop-web', day(2, 15), 45, 'More tax rounding'),
  ], { known: ACME, features: TAX });
  startReview(d, NOW);
  const input = classifierInput(d, NOW);
  const [banner, more] = segIds(input, 'shop-web');
  save(d, [
    { project: 'acme', features: [feat(segIds(input, 'acme'), { feature: 'f_tax', title: 'Checkout tax fix' })] },
    { project: 'shop-web', features: [
      feat([banner], { title: 'Storefront banner', belongsTo: 'acme', partOf: 'f_tax' }),
      feat([more], { title: 'Tax rounding', belongsTo: 'acme', partOf: 'f_tax', sameWork: true }),
    ] },
  ]);
  editReview(d, { action: 'join' });
  const rows = buildRows(readDraft(d));
  assert.deepEqual(rows.map((r) => [r.title, r.projectName]).sort(), [['Checkout tax fix', 'Acme'], ['Storefront banner', 'Acme']]);
  assert.equal(rows.find((r) => r.featureId === 'f_tax').segments.length, 2);
});

test('catch-all folder: rows are suggested for different projects and moved one by one, without joining the folder', () => {
  const d = dataWith([
    ...turn('s1', '/Users/me', day(2, 9), 15, 'acme checkout tax question'),
    ...turn('s2', '/Users/me', day(2, 11), 40, 'petlr flower library prompt'),
  ], { known: { ...ACME, petlr: 'Petlr', '/Users/me': 'Home' }, features: TAX });
  startReview(d, NOW);
  const input = classifierInput(d, NOW);
  const [a, b] = segIds(input, '/Users/me');
  save(d, [{ project: '/Users/me', features: [
    feat([a], { title: 'Tax question', belongsTo: 'acme', partOf: 'f_tax' }),
    feat([b], { title: 'Flower library prompts', belongsTo: 'petlr' }),
  ] }]);
  const table = tableFor(d);
  assert.match(table, /In Home: row \d looks like Acme work; row \d looks like Petlr work\. row \d \(15m\) would go into “Checkout tax fix”/);
  editReview(d, { action: 'join', rows: [buildRows(readDraft(d)).find((r) => r.title === 'Flower library prompts').n] });
  let rows = buildRows(readDraft(d));
  assert.deepEqual(rows.map((r) => [r.title, r.projectName]).sort(), [['Flower library prompts', 'Petlr'], ['Tax question', 'Home']]);
  assert.equal(readDraft(d).projects['/Users/me'], 'Home');
  editReview(d, { action: 'keep_apart' });
  assert.doesNotMatch(tableFor(d), /Looks like part of another project/);
});

test('suggestions pointing at the same project or an unknown project are ignored', () => {
  const d = dataWith([...turn('s1', 'acme', day(2, 9), 20, 'Work')], { known: ACME });
  startReview(d, NOW);
  const input = classifierInput(d, NOW);
  save(d, [{ project: 'acme', features: [feat(segIds(input, 'acme'), { belongsTo: 'nowhere' })] }]);
  assert.doesNotMatch(tableFor(d), /Looks like part/);
});

test('moving a small row by hand points at the related rows of that project and day', () => {
  const d = dataWith([
    ...turn('s1', 'acme', day(2, 9), 60, 'Tax work'),
    ...turn('s2', 'shop-web', day(2, 14), 12, 'Tax label'),
  ], { known: ACME });
  startReview(d, NOW);
  tableFor(d);
  const small = buildRows(readDraft(d)).find((r) => r.project === 'shop-web');
  const out = editReview(d, { action: 'move', row: small.n, project: 'Acme' });
  assert.match(out, /Row \d \(12m\) is now its own row in Acme on .*If it is part of row \d “Tax work”, merge it in\./);
});

test('work that looks personal is marked and can be kept', () => {
  const d = dataWith([...turn('s1', 'acme', day(2, 9), 20, 'Work'), ...turn('s2', 'acme', day(2, 13), 10, 'best biryani near me')], { known: ACME });
  startReview(d, NOW);
  const [w, p] = segIds(classifierInput(d, NOW), 'acme');
  save(d, [{ project: 'acme', features: [feat([w]), feat([p], { title: 'Restaurant search', personal: true })] }]);
  const table = tableFor(d);
  assert.match(table, /Restaurant search \(personal\?\)/);
  assert.match(table, /Looks personal, not work:\*\* row 2\. Drop it, or keep it\?/);
  assert.doesNotMatch(editReview(d, { action: 'keep', rows: [2] }), /personal/);
});

test('a lot of pending work is read in pages; later pages can continue features from earlier ones', () => {
  const long = 'x'.repeat(290);
  const events = [];
  for (let i = 0; i < 200; i++) events.push(...turn(`s${i}`, i < 20 ? 'shop-web' : 'acme', day(1, 0) + i * 6 * MIN, 5, `${long} ${i}`));
  const d = dataWith(events, { known: ACME });
  const r = startReview(d, NOW);
  assert.equal(r.toGroup, 200);
  const first = classifierInput(d, NOW, { page: 1 });
  assert.ok(first.pages >= 2);
  assert.ok(JSON.stringify(first).length < 60000, 'one page fits in one tool result');
  assert.equal(first.projects[0].project, 'acme');
  const seen = new Set();
  let featureId;
  for (let p = 1; p <= first.pages; p++) {
    const page = classifierInput(d, NOW, { page: p });
    for (const proj of page.projects) {
      const ids = proj.segments.map((s) => s.id);
      ids.forEach((id) => { assert.ok(!seen.has(id)); seen.add(id); });
      const cont = proj.recentFeatures.find((f) => f.title === `${proj.project} work`);
      if (proj.project === 'acme' && p > 1) { assert.ok(cont); featureId = cont.id; }
      save(d, [{ project: proj.project, features: [feat(ids, { feature: cont?.id || 'new', title: `${proj.project} work` })] }]);
    }
  }
  assert.equal(seen.size, 200);
  tableFor(d);
  const rows = buildRows(readDraft(d));
  assert.deepEqual(rows.map((x) => x.title).sort(), ['acme work', 'shop-web work']);
  assert.equal(rows.find((x) => x.title === 'acme work').featureId, featureId);
});

test('several changes at once: row numbers mean the table shown, one undo reverts all, a failure changes nothing', () => {
  const d = dataWith([
    ...turn('s1', 'acme', day(2, 9), 20, 'A'),
    ...turn('s2', 'acme', day(2, 11), 20, 'B'),
    ...turn('s3', 'acme', day(2, 13), 20, 'C'),
    ...turn('s4', 'shop-web', day(2, 15), 10, 'D'),
  ], { known: ACME });
  startReview(d, NOW);
  tableFor(d);
  const n = (t) => buildRows(readDraft(d)).find((r) => r.title === t).n;
  const [a, b, c, dd] = ['A', 'B', 'C', 'D'].map(n);
  editReview(d, { edits: [
    { action: 'drop', row: a },
    { action: 'move', row: dd, project: 'Acme' },
    { action: 'merge', rows: [c, dd] },
    { action: 'set_time', row: b, minutes: 60 },
  ] });
  let rows = buildRows(readDraft(d));
  assert.deepEqual(rows.map((r) => [r.title, r.logMinutes, r.segments.length]).sort(), [['B', 60, 1], ['C', 30, 2]]);
  editReview(d, { action: 'undo' });
  assert.equal(buildRows(readDraft(d)).length, 4);
  const before = JSON.stringify(buildRows(readDraft(d)));
  assert.throws(() => editReview(d, { edits: [{ action: 'drop', row: 1 }, { action: 'set_time', row: 99, minutes: 5 }] }),
    /Change 2 of 2 \(set_time\) failed: There is no row 99\. Nothing was changed\./);
  assert.equal(JSON.stringify(buildRows(readDraft(d))), before);
  assert.throws(() => editReview(d, { edits: [{ action: 'drop', row: 1 }, { action: 'set_time', row: 1, minutes: 5 }] }), /Row 1 was dropped/);
});

test('merging rows: other days keep their day with a note; other projects get a clear message', () => {
  const d = dataWith([
    ...turn('s1', 'acme', day(2, 9), 20, 'A'),
    ...turn('s2', 'acme', day(3, 9), 20, 'B'),
    ...turn('s3', 'shop-web', day(2, 13), 20, 'C'),
  ], { known: ACME });
  startReview(d, NOW);
  tableFor(d);
  const n = (t) => buildRows(readDraft(d)).find((r) => r.title === t).n;
  const out = editReview(d, { action: 'merge', rows: [n('A'), n('B')] });
  assert.match(out, /Rows on different days stay on their own days; they now share the title “A”/);
  assert.deepEqual(buildRows(readDraft(d)).filter((r) => r.title === 'A').map((r) => r.date), ['2026-12-02', '2026-12-03']);
  assert.throws(() => editReview(d, { action: 'merge', rows: [n('A'), n('C')] }), /Move row \d to Acme first/);
});

test('leaving a review halfway: the next review keeps the changes and only groups new work', () => {
  const d = dataWith([...turn('s1', 'acme', day(2, 9), 20, 'A'), ...turn('s2', 'acme', day(3, 9), 50, 'B')], { known: ACME });
  startReview(d, NOW);
  tableFor(d);
  const n = (t) => buildRows(readDraft(d)).find((r) => r.title.startsWith(t))?.n;
  editReview(d, { edits: [
    { action: 'rename', row: n('A'), title: 'Renamed A' },
    { action: 'set_time', row: n('B'), minutes: 90 },
    { action: 'move_date', row: n('B'), date: '2026-12-01' },
    { action: 'add', project: 'Acme', date: '2026-12-02', minutes: 30, title: 'Client call' },
  ] });
  fs.appendFileSync(path.join(d, 'events', '2026-12-05.jsonl'), turn('s3', 'acme', day(5, 9), 20, 'C').map((e) => JSON.stringify({ v: 1, ...e })).join('\n') + '\n');
  const r = startReview(d, NOW);
  assert.deepEqual([r.resumed, r.toGroup], [true, 1]);
  assert.deepEqual(classifierInput(d, NOW).projects[0].segments.map((s) => s.prompt), ['C']);
  tableFor(d);
  const rows = buildRows(readDraft(d)).map((x) => [x.title, x.date, x.logMinutes]).sort();
  assert.deepEqual(rows, [['B', '2026-12-01', 90], ['C', '2026-12-05', 15], ['Client call', '2026-12-02', 30], ['Renamed A', '2026-12-02', 15]]);
  editReview(d, { action: 'undo' });
  assert.ok(buildRows(readDraft(d)).some((x) => x.title === 'A'), 'undo still works after continuing');
  startReview(d, NOW, new Set(), { fresh: true });
  tableFor(d);
  assert.deepEqual(buildRows(readDraft(d)).map((x) => x.title).sort(), ['A', 'B', 'C']);
});
