import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeGoogle } from './fake-google.mjs';
import { updateState, readSubmitted, readDraft } from '../plugins/timesheet/lib/store.mjs';
import { startReview, tableFor, editReview, buildRows, suggestProjectName, classifierInput, saveClassification } from '../plugins/timesheet/lib/review.mjs';
import { completeLogin, readLink, resetTokenCache, logout } from '../plugins/timesheet/lib/google/account.mjs';
import { submitReview, recoverEarlierSubmit, segmentsAwaitingConfirmation } from '../plugins/timesheet/lib/submit.mjs';
import { saveDaysOff, saveDayLabels } from '../plugins/timesheet/lib/days-off.mjs';
import { fromSerial, planMonth, toSerial } from '../plugins/timesheet/lib/google/layout.mjs';
import { localDate } from '../plugins/timesheet/lib/time.mjs';

process.env.TIMESHEET_TOKEN_STORE = 'file';
const MIN = 60000;
const day = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const nov = (d, h, m = 0) => new Date(2026, 10, d, h, m).getTime();

function machine(events = []) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-g-'));
  updateState(dataDir, (s) => { s.tracking = true; });
  addWork(dataDir, events);
  return dataDir;
}
function addWork(dataDir, events) {
  fs.mkdirSync(path.join(dataDir, 'events'), { recursive: true });
  for (const ev of events) fs.appendFileSync(path.join(dataDir, 'events', `${localDate(ev.t)}.jsonl`), JSON.stringify({ v: 1, ...ev }) + '\n');
}
const turn = (s, p, t, mins, x) => [{ t, e: 'prompt', s, p, n: p, x }, { t: t + mins * MIN, e: 'stop', s, p }];
const login = async (dataDir, g, who = 'alice') => {
  resetTokenCache();
  return completeLogin(dataDir, { refresh_token: `rt-${who}`, access_token: 'unused', expires_in: 0 }, g.fetch);
};
const files = (g, who = 'alice') => Object.values(g.accounts[who].files);
const file = (g, prefix, who = 'alice') => files(g, who).find((f) => f.name.startsWith(prefix));
const MONTH_FILE = { 'Dec 2026': 'Timesheet – December 2026', 'Nov 2026': 'Timesheet – November 2026' };
const tab = (g, name, month, who = 'alice') => file(g, MONTH_FILE[month], who)?.sheets.find((s) => s.title === name);
// Rows below the header and total row, as [date, title, description, real, logged, id].
const body = (sheet) => sheet.grid.slice(2).map((r) => [typeof r[0] === 'number' ? fromSerial(r[0]) : r[0], ...(r || []).slice(1, 6)]);
const work = (sheet) => body(sheet).filter((r) => r[1]);
async function review(dataDir, g, now = day(5, 12)) {
  startReview(dataDir, now, segmentsAwaitingConfirmation(dataDir));
  tableFor(dataDir);
  resetTokenCache();
  return submitReview(dataDir, { fetchImpl: g.fetch, now });
}

test('layout: work fills its day, more work that day goes just below, labels take empty days only', () => {
  const values = ['2026-12-01', '2026-12-02', '2026-12-03'].map((d) => [toSerial(d)]);
  const ops = planMonth(values, [
    { date: '2026-12-02', entryId: 'a' },
    { date: '2026-12-02', entryId: 'b' },
    { date: '2026-12-01', entryId: 'c' },
  ], [{ date: '2026-12-03', kind: 'leave' }, { date: '2026-12-01', kind: 'holiday' }]);
  assert.deepEqual(ops.map((o) => [o.op, o.row, o.entry?.entryId || o.label?.kind || '']), [
    ['label', 2, 'holiday'],
    ['label', 4, 'leave'],
    ['insert', 3, ''],
    ['entry', 3, 'c'],
    ['entry', 4, 'a'],
    ['insert', 5, ''],
    ['entry', 5, 'b'],
  ]);
  assert.deepEqual(planMonth([[toSerial('2026-12-01'), 'x', '', 1, 1, 'a']], [{ date: '2026-12-01', entryId: 'a' }]), []);
});

test('sign-in creates one Timesheets folder; same account on two machines shares it; another account gets its own', async () => {
  const g = new FakeGoogle();
  g.addAccount('bob', 'Bob');
  const r = await login(machine(), g);
  assert.equal(r.user.email, 'alice@example.com');
  await login(machine(), g);
  assert.deepEqual(files(g).map((f) => [f.name, f.appProperties.timesheetKind]), [['Timesheets – Alice', 'folder']]);
  await login(machine(), g, 'bob');
  assert.equal(files(g, 'bob')[0].name, 'Timesheets – Bob');
});

test('submit: one file per month in the folder, with a Summary and a tab per project listing every day', async () => {
  const g = new FakeGoogle();
  const d = machine([
    ...turn('s1', 'github.com/acme/shop', nov(30, 9), 50, 'Build checkout'),
    ...turn('s2', 'github.com/acme/shop', day(2, 9), 30, 'Fix images'),
    ...turn('s3', 'github.com/acme/shop', day(2, 14), 20, 'Write tests for checkout'),
    ...turn('s4', '/Users/me/notes', day(1, 9), 20, 'Write notes'),
  ]);
  await login(d, g);
  const r = await review(d, g);
  assert.equal(r.failure, null);
  assert.equal(r.written, 4);
  assert.deepEqual(r.files.map((f) => f.name), ['Timesheet – December 2026 – Alice', 'Timesheet – November 2026 – Alice']);

  const folder = file(g, 'Timesheets');
  const decFile = file(g, 'Timesheet – December 2026 – Alice');
  assert.deepEqual(decFile.parents, [folder.id]);
  assert.deepEqual(decFile.sheets.map((s) => s.title), ['Summary', 'Notes', 'Shop']);
  assert.deepEqual(file(g, 'Timesheet – November 2026').sheets.map((s) => s.title), ['Summary', 'Shop']);

  const dec = tab(g, 'Shop', 'Dec 2026');
  assert.deepEqual(dec.grid[0].slice(0, 5), ['Date', 'Title', 'Description', 'Real time (h)', 'Logged time (h)']);
  assert.equal(dec.grid[1][0], 'Total');
  assert.equal(body(dec).length, 32);
  assert.deepEqual(body(dec).slice(0, 4).map((x) => [x[0], x[1] || '']), [
    ['2026-12-01', ''],
    ['2026-12-02', 'Fix images'],
    ['2026-12-02', 'Write tests for checkout'],
    ['2026-12-03', ''],
  ]);
  assert.equal(body(tab(g, 'Shop', 'Nov 2026')).length, 30);

  const summary = tab(g, 'Summary', 'Dec 2026').grid;
  assert.deepEqual(summary[0], ['Date', 'Notes', 'Shop', 'Total', 'Note']);
  assert.equal(summary.length, 2 + 31);
  assert.equal(summary[2][2], "=SUMIF('Shop'!$A$3:$A,$A3,'Shop'!$E$3:$E)");
  assert.equal(summary[1][3], '=SUM(D3:D33)');
});

test('acceptance 6: running submit twice adds no duplicate rows; later work on the same feature and date is added to its row', async () => {
  const g = new FakeGoogle();
  const d = machine(turn('s1', 'app', day(2, 9), 30, 'Task'));
  await login(d, g);
  await review(d, g);
  assert.equal(startReview(d, day(5, 12)).segments, 0);
  assert.equal(work(tab(g, 'App', 'Dec 2026')).length, 1);

  addWork(d, turn('s1', 'app', day(2, 9, 35), 20, 'Task continued'));
  startReview(d, day(5, 12));
  tableFor(d);
  const draft = readDraft(d);
  const fid = Object.keys(JSON.parse(fs.readFileSync(path.join(d, 'features.json'), 'utf8')).features)[0];
  const newFid = Object.values(draft.assign)[0];
  draft.features = { [fid]: { ...draft.features[newFid], id: fid } };
  for (const k of Object.keys(draft.assign)) draft.assign[k] = fid;
  fs.writeFileSync(path.join(d, 'review.json'), JSON.stringify(draft));
  resetTokenCache();
  await submitReview(d, { fetchImpl: g.fetch, now: day(5, 12) });
  assert.deepEqual(work(tab(g, 'App', 'Dec 2026')).map((r) => [r[1], r[3], r[4], r[5]]), [['Task', 0.92, 1, `${fid}-2026-12-02-2`]]);
  assert.equal(startReview(d, day(5, 12)).segments, 0);
});

test('acceptance 7: offline submit leaves everything pending and keeps the review', async () => {
  const g = new FakeGoogle();
  const d = machine(turn('s1', 'app', day(2, 9), 30, 'Task'));
  await login(d, g);
  startReview(d, day(5, 12));
  tableFor(d);
  editReview(d, { action: 'set_time', row: 1, minutes: 60 });
  g.offline = true;
  resetTokenCache();
  await assert.rejects(submitReview(d, { fetchImpl: g.fetch }), (e) => e.offline);
  assert.deepEqual(readSubmitted(d).segments, {});
  assert.equal(buildRows(readDraft(d))[0].logMinutes, 60);
  g.offline = false;
  resetTokenCache();
  const r = await submitReview(d, { fetchImpl: g.fetch });
  assert.equal(r.written, 1);
  assert.equal(work(tab(g, 'App', 'Dec 2026'))[0][4], 1);
});

test('expired sign-in: nothing submitted, clear message', async () => {
  const g = new FakeGoogle();
  const d = machine(turn('s1', 'app', day(2, 9), 30, 'Task'));
  await login(d, g);
  delete g.tokens['rt-alice'];
  startReview(d, day(5, 12));
  tableFor(d);
  resetTokenCache();
  await assert.rejects(submitReview(d, { fetchImpl: g.fetch }), (e) => e.signInNeeded && /login/.test(e.message));
  assert.deepEqual(readSubmitted(d).segments, {});
});

test('partial failure: written rows are kept, the rest stay pending in the review', async () => {
  const g = new FakeGoogle();
  const d = machine([...turn('s1', 'aaa', day(2, 9), 30, 'A'), ...turn('s2', 'bbb', day(2, 11), 30, 'B')]);
  await login(d, g);
  g.failWritesFor = 'Bbb';
  const r = await review(d, g);
  assert.equal(r.written, 1);
  assert.ok(r.failure);
  assert.deepEqual(buildRows(readDraft(d)).map((x) => x.projectName), ['Bbb']);
  g.failWritesFor = null;
  resetTokenCache();
  const r2 = await submitReview(d, { fetchImpl: g.fetch });
  assert.equal(r2.written, 1);
  assert.equal(work(tab(g, 'Aaa', 'Dec 2026')).length, 1);
  assert.equal(work(tab(g, 'Bbb', 'Dec 2026')).length, 1);
});

test('crash after writing but before recording: recovery confirms rows and never duplicates', async () => {
  const g = new FakeGoogle();
  const d = machine(turn('s1', 'app', day(2, 9), 30, 'Task'));
  await login(d, g);
  startReview(d, day(5, 12));
  tableFor(d);
  const realUnlink = fs.unlinkSync;
  let crashed = false;
  fs.unlinkSync = (p) => {
    if (!crashed && String(p).endsWith('submit-journal.json')) { crashed = true; throw new Error('crash'); }
    return realUnlink(p);
  };
  resetTokenCache();
  await assert.rejects(submitReview(d, { fetchImpl: g.fetch }));
  fs.unlinkSync = realUnlink;
  fs.writeFileSync(path.join(d, 'submitted.json'), '{}');
  assert.equal(segmentsAwaitingConfirmation(d).size, 1);
  assert.equal(startReview(d, day(5, 12), segmentsAwaitingConfirmation(d)).segments, 0);
  resetTokenCache();
  assert.equal(await recoverEarlierSubmit(d, g.fetch), 1);
  assert.equal(startReview(d, day(5, 12)).segments, 0);
  assert.equal(work(tab(g, 'App', 'Dec 2026')).length, 1);
});

test('acceptance 10: rows edited or typed by hand are never changed', async () => {
  const g = new FakeGoogle();
  const d = machine(turn('s1', 'app', day(1, 9), 30, 'Task'));
  await login(d, g);
  await review(d, g);
  const t = tab(g, 'App', 'Dec 2026');
  t.grid[2][1] = 'Edited by hand';
  t.grid[3][1] = 'Typed into an empty day';
  addWork(d, turn('s2', 'app', day(2, 9), 30, 'More'));
  await review(d, g);
  assert.deepEqual(work(t).map((r) => [r[0], r[1]]), [
    ['2026-12-01', 'Edited by hand'],
    ['2026-12-02', 'Typed into an empty day'],
    ['2026-12-02', 'More'],
  ]);
});

test('text that looks like a formula is written as plain text', async () => {
  const g = new FakeGoogle();
  const d = machine(turn('s1', 'app', day(2, 9), 30, 'Task'));
  await login(d, g);
  startReview(d, day(5, 12));
  tableFor(d);
  editReview(d, { action: 'rename', row: 1, title: '=IMPORTXML("x")' });
  resetTokenCache();
  await submitReview(d, { fetchImpl: g.fetch });
  assert.equal(typeof work(tab(g, 'App', 'Dec 2026'))[0][1], 'string');
});

test('logout removes the stored sign-in', async () => {
  const g = new FakeGoogle();
  const d = machine();
  await login(d, g);
  await logout(d, g.fetch);
  assert.equal(readLink(d), null);
  assert.equal(fs.existsSync(path.join(d, 'google-token.json')), false);
});

test('project names: a readable name is suggested from the folder or repo', () => {
  assert.equal(suggestProjectName('github.com/acme/billing-api'), 'Billing API');
  assert.equal(suggestProjectName('FE_bloomvision'), 'FE Bloomvision');
  assert.equal(suggestProjectName('/Users/me/myCoolApp'), 'My Cool App');
});

test('project names: taken from the repo, saved on submit; renaming later renames the tab', async () => {
  const g = new FakeGoogle();
  const d = machine(turn('s1', 'github.com/acme/shop-web', day(1, 9), 30, 'Checkout'));
  await login(d, g);
  startReview(d, day(5, 12));
  const table = tableFor(d);
  assert.match(table, /New project tab: Shop Web\./);
  assert.doesNotMatch(table, /confirm/);
  assert.match(editReview(d, { action: 'rename_project', project: 'Shop Web', name: 'Acme Storefront' }), /New project tab: Acme Storefront\./);
  assert.throws(() => editReview(d, { action: 'rename_project', project: 'Nope', name: 'X' }), /no project called/);
  resetTokenCache();
  await submitReview(d, { fetchImpl: g.fetch, now: day(5, 12) });
  assert.ok(tab(g, 'Acme Storefront', 'Dec 2026'));

  addWork(d, turn('s1', 'github.com/acme/shop-web', day(2, 9), 30, 'Checkout fixes'));
  startReview(d, day(5, 12));
  const second = tableFor(d);
  assert.doesNotMatch(second, /New project/);
  editReview(d, { action: 'rename_project', project: 'Acme Storefront', name: 'Storefront' });
  resetTokenCache();
  await submitReview(d, { fetchImpl: g.fetch, now: day(5, 12) });
  assert.equal(tab(g, 'Acme Storefront', 'Dec 2026'), undefined);
  assert.equal(work(tab(g, 'Storefront', 'Dec 2026')).length, 2);
  assert.deepEqual(file(g, 'Timesheet – December 2026').sheets.map((s) => s.title), ['Summary', 'Storefront']);
});

test('a new folder joined to an existing project: its work goes into that tab now and in later reviews', async () => {
  const g = new FakeGoogle();
  const d = machine(turn('s1', 'acme', day(1, 9), 60, 'Tax work'));
  await login(d, g);
  await review(d, g);
  addWork(d, turn('s2', 'shop-web', day(2, 9), 10, 'Tax label'));
  startReview(d, day(5, 12));
  const input = classifierInput(d, day(5, 12));
  const fid = input.otherProjects[0].features[0].id;
  saveClassification(d, { projects: [{ project: 'shop-web', features: [{ feature: 'new', title: 'Tax label', description: 'x', confidence: 'high', segments: input.projects[0].segments.map((s) => s.id), belongsTo: 'acme', partOf: fid }] }] }, day(5, 12));
  tableFor(d);
  editReview(d, { action: 'join' });
  resetTokenCache();
  await submitReview(d, { fetchImpl: g.fetch, now: day(5, 12) });
  assert.deepEqual(file(g, 'Timesheet – December 2026').sheets.map((s) => s.title), ['Summary', 'Acme']);
  addWork(d, turn('s3', 'shop-web', day(3, 9), 30, 'More label work'));
  startReview(d, day(5, 12));
  assert.doesNotMatch(tableFor(d), /New project|Looks like part/);
  assert.deepEqual(buildRows(readDraft(d)).map((r) => r.projectName), ['Acme']);
});

test('days off: colour rules on every project tab and the Summary, kept in sync, not rewritten when unchanged', async () => {
  const g = new FakeGoogle();
  const d = machine(turn('s1', 'app', day(1, 9), 30, 'Task'));
  saveDaysOff(d, [6, 0]);
  await login(d, g);
  await review(d, g);
  const formulas = (t) => t.rules.map((r) => r.booleanRule.condition.values[0].userEnteredValue);
  const t = tab(g, 'App', 'Dec 2026');
  assert.ok(formulas(t).some((f) => f.includes('WEEKDAY($A3)=7') && f.includes('WEEKDAY($A3)=1')));
  assert.ok(formulas(t).some((f) => f.includes('$F3="holiday"')));
  assert.ok(formulas(tab(g, 'Summary', 'Dec 2026')).some((f) => f.includes('WEEKDAY($A3)=7')));
  assert.ok(formulas(t).some((f) => f.includes('$A3<TODAY()') && f.includes(`INDIRECT("'Summary'!$C$3:$C")`)));
  assert.ok(formulas(tab(g, 'Summary', 'Dec 2026')).some((f) => f.includes('$A3<TODAY(),N($C3)=0')));
  const writes = g.ruleWrites;

  addWork(d, turn('s1', 'app', day(2, 9), 30, 'More'));
  await review(d, g);
  assert.equal(g.ruleWrites, writes);

  saveDaysOff(d, [0]);
  addWork(d, turn('s1', 'app', day(2, 11), 30, 'Even more'));
  await review(d, g);
  const now = formulas(t);
  assert.ok(now.some((f) => f.includes('WEEKDAY($A3)=1')));
  assert.ok(!now.some((f) => f.includes('WEEKDAY($A3)=7')));
  assert.equal(now.length, 5);
});

test('holiday and leave: written as a labelled row in every project tab of that month, and noted in the Summary', async () => {
  const g = new FakeGoogle();
  const d = machine([...turn('s1', 'aaa', day(1, 9), 30, 'A'), ...turn('s2', 'bbb', day(2, 9), 30, 'B')]);
  await login(d, g);
  await review(d, g);
  saveDayLabels(d, [{ date: '2026-12-03', kind: 'leave', note: 'sick' }, { date: '2026-12-25', kind: 'holiday', note: 'Christmas' }]);
  addWork(d, turn('s1', 'aaa', day(4, 9), 30, 'A again'));
  await review(d, g);
  for (const name of ['Aaa', 'Bbb']) {
    const rows = body(tab(g, name, 'Dec 2026'));
    assert.deepEqual(rows.find((r) => r[0] === '2026-12-03').slice(1, 2).concat(rows.find((r) => r[0] === '2026-12-03')[5]), ['Leave: sick', 'leave']);
    assert.equal(rows.find((r) => r[0] === '2026-12-25')[1], 'Holiday: Christmas');
    assert.ok(tab(g, name, 'Dec 2026').merges.length >= 2);
  }
  const ov = tab(g, 'Summary', 'Dec 2026').grid;
  const noteCol = ov[0].indexOf('Note');
  assert.equal(ov.find((r) => r[0] === toSerial('2026-12-25'))[noteCol], 'Holiday: Christmas');
});

test('two tabs for one project are joined: rows move to one tab, the other tab goes, Summary has one column', async () => {
  const g = new FakeGoogle();
  const d = machine(turn('s1', '/Users/me/web', day(1, 9), 30, 'Folder work'));
  await login(d, g);
  await review(d, g);
  addWork(d, turn('s2', 'github.com/acme/web', day(2, 9), 30, 'Repo work'));
  startReview(d, day(5, 12));
  tableFor(d);
  editReview(d, { action: 'rename_project', project: 'github.com/acme/web', name: 'Web Repo' });
  resetTokenCache();
  await submitReview(d, { fetchImpl: g.fetch, now: day(5, 12) });
  assert.deepEqual(file(g, 'Timesheet – December 2026').sheets.map((s) => s.title), ['Summary', 'Web', 'Web Repo']);

  addWork(d, turn('s2', 'github.com/acme/web', day(3, 9), 30, 'More repo work'));
  startReview(d, day(5, 12));
  tableFor(d);
  editReview(d, { action: 'rename_project', project: 'Web Repo', name: 'Web' });
  resetTokenCache();
  await submitReview(d, { fetchImpl: g.fetch, now: day(5, 12) });
  assert.deepEqual(file(g, 'Timesheet – December 2026').sheets.map((s) => s.title), ['Summary', 'Web']);
  assert.deepEqual(work(tab(g, 'Web', 'Dec 2026')).map((r) => [r[0], r[1]]), [
    ['2026-12-01', 'Folder work'], ['2026-12-02', 'Repo work'], ['2026-12-03', 'More repo work'],
  ]);
  assert.deepEqual(tab(g, 'Summary', 'Dec 2026').grid[0], ['Date', 'Web', 'Total', 'Note']);

  addWork(d, turn('s1', '/Users/me/web', day(4, 9), 30, 'Folder again'));
  await review(d, g);
  assert.deepEqual(file(g, 'Timesheet – December 2026').sheets.map((s) => s.title), ['Summary', 'Web']);
  assert.equal(work(tab(g, 'Web', 'Dec 2026')).length, 4);
});

test('joining tabs keeps a tab that has text typed by hand', async () => {
  const g = new FakeGoogle();
  const d = machine([...turn('s1', '/Users/me/web', day(1, 9), 30, 'Folder work'), ...turn('s2', 'github.com/acme/web', day(1, 11), 30, 'Repo work')]);
  await login(d, g);
  startReview(d, day(5, 12));
  tableFor(d);
  editReview(d, { action: 'rename_project', project: '/Users/me/web', name: 'Old' });
  resetTokenCache();
  await submitReview(d, { fetchImpl: g.fetch, now: day(5, 12) });
  tab(g, 'Old', 'Dec 2026').grid[5][1] = 'My own note';
  addWork(d, turn('s2', 'github.com/acme/web', day(2, 9), 30, 'More'));
  startReview(d, day(5, 12));
  tableFor(d);
  editReview(d, { action: 'rename_project', project: 'Web', name: 'Old' });
  resetTokenCache();
  await submitReview(d, { fetchImpl: g.fetch, now: day(5, 12) });
  const old = file(g, 'Timesheet – December 2026').sheets.find((s) => s.grid.some((r) => r?.[1] === 'My own note'));
  assert.ok(old);
  assert.equal(work(old).filter((r) => r[5]).length, 0);
  const kept = file(g, 'Timesheet – December 2026').sheets.find((s) => s !== old && s.title.startsWith('Old'));
  assert.deepEqual(work(kept).map((r) => r[1]).sort(), ['Folder work', 'More', 'Repo work']);
});
