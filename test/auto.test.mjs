import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FakeGoogle } from './fake-google.mjs';
import { updateState, readState, readDraft } from '../plugins/timesheet/lib/store.mjs';
import { startReview, classifierInput, saveClassification, pendingSegments, buildRows } from '../plugins/timesheet/lib/review.mjs';
import { completeLogin, resetTokenCache } from '../plugins/timesheet/lib/google/account.mjs';
import { submitReview } from '../plugins/timesheet/lib/submit.mjs';
import { claimAutoRun, autoDue, runAuto, settleReview } from '../plugins/timesheet/lib/auto.mjs';
import { resolveProject } from '../plugins/timesheet/lib/project.mjs';
import { fromSerial } from '../plugins/timesheet/lib/google/layout.mjs';
import { localDate } from '../plugins/timesheet/lib/time.mjs';

process.env.TIMESHEET_TOKEN_STORE = 'file';
const MIN = 60000;
const HOUR = 60 * MIN;
const day = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const HOOK = fileURLToPath(new URL('../plugins/timesheet/scripts/hook.mjs', import.meta.url));

function machine(events = []) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-auto-'));
  updateState(dataDir, (s) => { s.tracking = true; });
  addWork(dataDir, events);
  return dataDir;
}
function addWork(dataDir, events) {
  fs.mkdirSync(path.join(dataDir, 'events'), { recursive: true });
  for (const ev of events) fs.appendFileSync(path.join(dataDir, 'events', `${localDate(ev.t)}.jsonl`), JSON.stringify({ v: 1, ...ev }) + '\n');
}
const turn = (s, p, t, mins, x) => [{ t, e: 'prompt', s, p, n: p, x }, { t: t + mins * MIN, e: 'stop', s, p }];
const login = async (dataDir, g) => {
  resetTokenCache();
  return completeLogin(dataDir, { refresh_token: 'rt-alice', access_token: 'unused', expires_in: 0 }, g.fetch);
};
const sheet = (g, name) => Object.values(g.accounts.alice.files).find((f) => f.name.startsWith('Timesheet – December 2026'))?.sheets.find((s) => s.title === name);
const work = (s) => s.grid.slice(2).filter((r) => r[1]).map((r) => [fromSerial(r[0]), r[1], r[3], r[4]]);

// Stands in for the feature-classifier agent: one feature per prompt title (the text before ":"),
// continuing a recent feature with the same title; "biryani" is personal; "skip" is left ungrouped.
const classifier = (now) => (dataDir) => {
  const input = classifierInput(dataDir, now);
  saveClassification(dataDir, { projects: input.projects.map((p) => {
    const byTitle = new Map();
    for (const s of p.segments) {
      if (/skip/.test(s.prompt)) continue;
      const title = s.prompt.split(':')[0];
      if (!byTitle.has(title)) byTitle.set(title, []);
      byTitle.get(title).push(s.id);
    }
    return { project: p.project, features: [...byTitle].map(([title, segments]) => ({
      feature: p.recentFeatures.find((f) => f.title === title)?.id || 'new',
      title,
      description: 'Did it.',
      confidence: 'high',
      segments,
      ...(/biryani/.test(title) ? { personal: true } : {}),
    })) };
  }) }, now);
};

test('the clock: starts on first use, is due after the interval, and follows the setting', () => {
  const d = machine();
  const t0 = day(1, 9);
  assert.equal(claimAutoRun(d, t0), false);
  assert.equal(readState(d).auto.since, t0);
  assert.equal(claimAutoRun(d, t0 + 23 * HOUR), false);
  assert.equal(claimAutoRun(d, t0 + 24 * HOUR), true);
  assert.equal(claimAutoRun(d, t0 + 24 * HOUR + MIN), false, 'a run that just started is not started twice');

  updateState(d, (s) => { s.settings.autoHours = 12; s.auto = { since: t0 }; });
  assert.equal(autoDue(readState(d), t0 + 11 * HOUR), false);
  assert.equal(autoDue(readState(d), t0 + 12 * HOUR), true);
  updateState(d, (s) => { s.settings.autoHours = 0; });
  assert.equal(claimAutoRun(d, t0 + 500 * HOUR), false);
});

test('automatic submit: groups and writes finished work with no questions, holds back personal rows, and carries on from where it stopped', async () => {
  const g = new FakeGoogle();
  const d = machine([
    ...turn('s1', 'github.com/acme/shop-web', day(2, 9), 50, 'Checkout: add tax'),
    ...turn('s2', 'github.com/acme/shop-web', day(2, 9, 30), 40, 'Search: fix filters'),
    ...turn('s3', 'github.com/acme/shop-web', day(2, 13), 10, 'best biryani near me'),
  ]);
  await login(d, g);
  const now = day(2, 18);
  const r = await runAuto(d, { now, classify: classifier(now), fetchImpl: g.fetch });
  assert.deepEqual([r.ok, r.written, r.held], [true, 2, 1]);
  assert.deepEqual(work(sheet(g, 'Shop Web')), [
    ['2026-12-02', 'Checkout', 0.83, 1],
    ['2026-12-02', 'Search', 0.67, 0.75],
  ], 'parallel sessions are both counted, logged time is rounded up');
  assert.equal(fs.existsSync(path.join(d, 'review.json')), false);
  assert.equal(fs.existsSync(path.join(d, 'auto.lock')), false);
  const state = readState(d);
  assert.equal(Object.keys(state.parked).length, 1);
  assert.deepEqual([state.auto.since, state.auto.retryAt], [now, null]);
  assert.deepEqual(pendingSegments(d, now).map((s) => s.prompt), ['best biryani near me']);

  // The next cycle: more work on the same feature that day is added to its row; held-back work is not looked at again.
  addWork(d, turn('s4', 'github.com/acme/shop-web', day(2, 19), 20, 'Checkout: tax tests'));
  const later = day(3, 18);
  let asked = null;
  const second = await runAuto(d, { now: later, classify: (dir) => { asked = classifierInput(dir, later).projects.flatMap((p) => p.segments.map((s) => s.prompt)); classifier(later)(dir); }, fetchImpl: g.fetch });
  assert.deepEqual(asked, ['Checkout: tax tests']);
  assert.deepEqual([second.ok, second.written, second.held], [true, 1, 0]);
  assert.deepEqual(work(sheet(g, 'Shop Web')), [
    ['2026-12-02', 'Checkout', 1.16, 1.25],
    ['2026-12-02', 'Search', 0.67, 0.75],
  ]);

  // A manual submit brings the held-back row up, whatever the classifier says this time.
  startReview(d, later);
  const ids = classifierInput(d, later).projects[0].segments.map((s) => s.id);
  saveClassification(d, { projects: [{ project: 'github.com/acme/shop-web', features: [{ feature: 'new', title: 'Lunch', description: 'Looked for lunch.', confidence: 'high', segments: ids }] }] }, later);
  const held = settleReview(d).filter((x) => x.personal);
  assert.equal(held.length, 1);
  resetTokenCache();
  await assert.rejects(submitReview(d, { fetchImpl: g.fetch, now: later }), /held back/);
  const { editReview } = await import('../plugins/timesheet/lib/review.mjs');
  editReview(d, { action: 'drop', row: held[0].n });
  await submitReview(d, { fetchImpl: g.fetch, now: later });
  assert.equal(work(sheet(g, 'Shop Web')).length, 2);
  assert.deepEqual(readState(d).parked, {});
  assert.equal(pendingSegments(d, later).length, 0);
});

test('automatic submit: work still in progress waits for the next run', async () => {
  const g = new FakeGoogle();
  const now = day(2, 12);
  const d = machine([
    ...turn('s1', 'app', day(2, 9), 30, 'Report: build it'),
    { t: now - 2 * MIN, e: 'prompt', s: 's2', p: 'app', n: 'app', x: 'Report: polish' },
  ]);
  await login(d, g);
  const r = await runAuto(d, { now, classify: classifier(now), fetchImpl: g.fetch });
  assert.equal(r.written, 1);
  assert.deepEqual(work(sheet(g, 'App')), [['2026-12-02', 'Report', 0.5, 0.5]]);
  addWork(d, [{ t: now + 13 * MIN, e: 'stop', s: 's2', p: 'app' }]);
  const later = day(3, 12);
  await runAuto(d, { now: later, classify: classifier(later), fetchImpl: g.fetch });
  assert.deepEqual(work(sheet(g, 'App')), [['2026-12-02', 'Report', 0.75, 0.75]]);
});

test('automatic submit: nothing is lost when Google is not connected, the grouping fails, or a review is open', async () => {
  const g = new FakeGoogle();
  const now = day(2, 18);
  const d = machine(turn('s1', 'app', day(2, 9), 30, 'Report: build it'));
  let called = 0;
  const classify = (dir) => { called++; classifier(now)(dir); };

  let r = await runAuto(d, { now, classify, fetchImpl: g.fetch });
  assert.deepEqual([r.ok, r.reason, called], [false, 'signin', 0]);
  assert.equal(readState(d).auto.retryAt, now + HOUR);

  await login(d, g);
  r = await runAuto(d, { now, classify: () => { throw new Error('claude is not installed'); }, fetchImpl: g.fetch });
  assert.deepEqual([r.ok, r.reason], [false, 'grouping']);
  assert.equal(fs.existsSync(path.join(d, 'review.json')), false);
  assert.equal(pendingSegments(d, now).length, 1);

  // Part of the work could not be grouped: the rest goes in, that part waits.
  addWork(d, turn('s2', 'app', day(2, 11), 20, 'skip this one'));
  startReview(d, now);
  r = await runAuto(d, { now, classify, fetchImpl: g.fetch });
  assert.deepEqual([r.ok, r.reason, called], [false, 'review-open', 0], 'a review the user has open is left alone');
  fs.unlinkSync(path.join(d, 'review.json'));
  r = await runAuto(d, { now, classify, fetchImpl: g.fetch });
  assert.deepEqual([r.ok, r.written], [true, 1]);
  assert.deepEqual(pendingSegments(d, now).map((s) => s.prompt), ['skip this one']);

  g.offline = true;
  resetTokenCache();
  addWork(d, turn('s3', 'app', day(2, 14), 20, 'Report: more'));
  r = await runAuto(d, { now, classify, fetchImpl: g.fetch });
  assert.equal(r.ok, false);
  assert.equal(pendingSegments(d, now).length, 2);
});

test('automatic submit: work in the wrong folder is moved to its project without asking', async () => {
  const g = new FakeGoogle();
  const now = day(3, 18);
  const d = machine(turn('s1', 'acme', day(2, 9), 60, 'Checkout: tax rounding'));
  await login(d, g);
  await runAuto(d, { now: day(2, 18), classify: classifier(day(2, 18)), fetchImpl: g.fetch });
  addWork(d, turn('s2', '/Users/me/Desktop', day(3, 9), 12, 'Checkout: fix the tax label'));
  const classify = (dir) => {
    const input = classifierInput(dir, now);
    const p = input.projects[0];
    const target = input.otherProjects.find((o) => o.name === 'Acme');
    saveClassification(dir, { projects: [{ project: p.project, features: [{ feature: 'new', title: 'Tax label', description: 'Fixed the label.', confidence: 'high', segments: p.segments.map((s) => s.id), belongsTo: target.project, partOf: target.features[0].id }] }] }, now);
  };
  const r = await runAuto(d, { now, classify, fetchImpl: g.fetch });
  assert.deepEqual([r.ok, r.written], [true, 1]);
  assert.equal(sheet(g, 'Desktop'), undefined);
  assert.deepEqual(work(sheet(g, 'Acme')).map((x) => [x[0], x[1]]), [['2026-12-02', 'Checkout'], ['2026-12-03', 'Checkout']]);
});

test('project name comes from the GitHub repo, not the folder it was cloned into', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-proj-')));
  const repo = path.join(dir, 'work-copy-2');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/shop-web.git'], { cwd: repo });
  assert.equal(resolveProject(repo).name, 'shop-web');
});

function hook(dataDir, input, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK], { env: { ...process.env, CLAUDE_PLUGIN_DATA: dataDir, ...env } });
    child.on('close', resolve);
    child.stdin.end(JSON.stringify(input));
  });
}

test('hooks: the automatic submit starts in the background when due, and its own Claude run is not tracked', async () => {
  const d = machine();
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-cwd-')));
  const input = { session_id: 's1', cwd, hook_event_name: 'UserPromptSubmit', prompt: 'Fix the login bug' };
  await hook(d, input, { TIMESHEET_AUTO: '1' });
  assert.equal(fs.existsSync(path.join(d, 'events')) && fs.readdirSync(path.join(d, 'events')).length > 0, false);
  assert.equal(readState(d).auto, undefined);

  await hook(d, input);
  assert.ok(readState(d).auto.since, 'the clock starts on first use');
  assert.equal(readState(d).auto.last, undefined);
  updateState(d, (s) => { s.auto.since = Date.now() - 25 * HOUR; });
  await hook(d, input);
  let last;
  for (let i = 0; i < 100 && !last; i++) {
    await new Promise((r) => setTimeout(r, 50));
    last = readState(d).auto.last;
  }
  assert.deepEqual([last?.ok, last?.reason], [false, 'signin'], 'the background run ran (and stopped: Google is not connected here)');
});

test('entries already in the sheet: list, change time and text, remove; add work done outside Claude; standup notes', async () => {
  const { listEntries, renderEntries, editEntry, addEntry, standup } = await import('../plugins/timesheet/lib/entries.mjs');
  const g = new FakeGoogle();
  const d = machine([
    ...turn('s1', 'app', day(1, 9), 60, 'Checkout: add tax'),
    ...turn('s2', 'app', day(1, 11), 30, 'Search: fix filters'),
    ...turn('s3', 'app', day(2, 9), 45, 'Report: export'),
  ]);
  await login(d, g);
  const now = day(2, 18);
  await runAuto(d, { now, classify: classifier(now), fetchImpl: g.fetch });
  const opts = { fetchImpl: g.fetch, now };
  resetTokenCache();

  let list = await listEntries(d, { from: '2026-12-01', to: '2026-12-02', fetchImpl: g.fetch });
  assert.deepEqual(list.map((e) => [e.date, e.project, e.title, e.logged]), [
    ['2026-12-01', 'App', 'Checkout', 1], ['2026-12-01', 'App', 'Search', 0.5], ['2026-12-02', 'App', 'Report', 0.75],
  ]);
  assert.match(renderEntries(list), /\| Tue, 1 Dec 2026 \| App \| Checkout \| Did it\. \| 1h 00m \|/);
  const id = (title) => list.find((e) => e.title === title).id;

  assert.match(await editEntry(d, { entry: id('Checkout'), minutes: 120, title: '[SHOP-482] Checkout tax' }, opts), /logged time 1h 00m → 2h 00m/);
  await editEntry(d, { entry: id('Search'), remove: true }, opts);
  await editEntry(d, { entry: id('Report'), remove: true }, opts);
  await assert.rejects(editEntry(d, { entry: id('Search'), minutes: 10 }, opts), /not in the sheet any more/);
  await assert.rejects(editEntry(d, { entry: 'nonsense', minutes: 10 }, opts), /entry id/);
  assert.deepEqual(work(sheet(g, 'App')), [['2026-12-01', '[SHOP-482] Checkout tax', 1, 2]]);
  const grid = sheet(g, 'App').grid.slice(2);
  assert.equal(grid.length, 31, 'every day of the month still has its row');
  assert.equal(pendingSegments(d, now).length, 0, 'removed work does not come back');

  await assert.rejects(addEntry(d, { project: 'Nope', minutes: 30, title: 'Call' }, opts), /not one of the projects.*App/);
  await assert.rejects(addEntry(d, { project: 'App', minutes: 30, title: 'Call', date: '2099-01-01' }, opts), /future/);
  assert.match(await addEntry(d, { project: 'app', minutes: 45, title: 'Client call about checkout', description: 'Walked the client through it.' }, opts), /Added “Client call about checkout” to App on Wed, 2 Dec 2026: 45m/);
  await addEntry(d, { project: 'Client Meetings', new_project: true, minutes: 30, title: 'Kickoff', date: '2026-12-01' }, opts);
  assert.deepEqual(work(sheet(g, 'App')).map((r) => [r[0], r[1], r[3]]), [['2026-12-01', '[SHOP-482] Checkout tax', 2], ['2026-12-02', 'Client call about checkout', 0.75]]);
  assert.deepEqual(work(sheet(g, 'Client Meetings')).map((r) => [r[0], r[1]]), [['2026-12-01', 'Kickoff']]);
  assert.deepEqual(sheet(g, 'Summary').grid[0], ['Date', 'App', 'Client Meetings', 'Total', 'Note']);

  const notes = await standup(d, opts);
  assert.match(notes, /\*\*Yesterday, Tue, 1 Dec 2026\*\* \(2h 30m\)\nApp\n- \[SHOP-482\] Checkout tax \(2h 00m\): Did it\.\nClient Meetings\n- Kickoff \(30m\)/);
  assert.match(notes, /\*\*Today so far, Wed, 2 Dec 2026\*\* \(45m\)\nApp\n- Client call about checkout \(45m\): Walked the client through it\./);
  assert.match(await standup(d, { ...opts, now: day(7, 9) }), /\*\*Last working day, Wed, 2 Dec 2026\*\*/);
});

test('pause: nothing is recorded until resume or until the time is up; the branch is kept for ticket ids', async () => {
  const CLI = fileURLToPath(new URL('../plugins/timesheet/scripts/cli.mjs', import.meta.url));
  const d = machine();
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-repo-')));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['checkout', '-q', '-b', 'feature/SHOP-482-tax-rounding'], { cwd: repo });
  const cli = (...args) => execFileSync(process.execPath, [CLI, ...args, '--data', d], { encoding: 'utf8' });
  const events = () => (fs.existsSync(path.join(d, 'events')) ? fs.readdirSync(path.join(d, 'events')).flatMap((f) => fs.readFileSync(path.join(d, 'events', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))) : []);
  const input = { session_id: 's1', cwd: repo, hook_event_name: 'UserPromptSubmit', prompt: 'Fix the rounding' };

  assert.match(cli('pause'), /paused\. Run \/timesheet:resume/);
  await hook(d, input);
  assert.equal(events().length, 0);
  assert.match(cli('status'), /Tracking: PAUSED/);
  assert.match(cli('resume'), /tracking again/);
  await hook(d, input);
  assert.deepEqual(events().map((e) => [e.e, e.b]), [['prompt', 'feature/SHOP-482-tax-rounding']]);

  assert.match(cli('pause', '30m'), /paused for 30m/);
  await hook(d, input);
  assert.equal(events().length, 1);
  updateState(d, (s) => { s.paused.until = Date.now() - 1000; });
  await hook(d, input);
  assert.equal(events().length, 2, 'tracking carries on by itself when the time is up');
  assert.match(cli('pause', '2h'), /paused for 2h 00m/);
  assert.match(cli('start'), /Timesheet tracking is ON/);
  assert.equal(readState(d).paused, undefined);

  await hook(d, { ...input, hook_event_name: 'Stop' });
  startReview(d, Date.now() + 20 * MIN);
  assert.equal(classifierInput(d).projects[0].segments[0].branch, 'feature/SHOP-482-tax-rounding');
});

test('standup submit: held-back rows are kept back without stopping the submit', async () => {
  const { holdBack } = await import('../plugins/timesheet/lib/auto.mjs');
  const g = new FakeGoogle();
  const now = day(2, 18);
  const d = machine([...turn('s1', 'app', day(2, 9), 30, 'Report: build it'), ...turn('s2', 'app', day(2, 13), 10, 'best biryani near me')]);
  await login(d, g);
  startReview(d, now);
  classifier(now)(d);
  assert.equal(holdBack(d, now).length, 1);
  resetTokenCache();
  const r = await submitReview(d, { fetchImpl: g.fetch, now });
  assert.equal(r.written, 1);
  assert.equal(Object.keys(readState(d).parked).length, 1);
  assert.deepEqual(pendingSegments(d, now).map((s) => s.prompt), ['best biryani near me']);
});
