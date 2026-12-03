import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { updateState } from '../plugins/timesheet/lib/store.mjs';
import { resolveProject } from '../plugins/timesheet/lib/project.mjs';

const HOOK = fileURLToPath(new URL('../plugins/timesheet/scripts/hook.mjs', import.meta.url));
const CLI = fileURLToPath(new URL('../plugins/timesheet/scripts/cli.mjs', import.meta.url));

function run(script, { dataDir, input, args = [], cwd }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd,
      env: { ...process.env, CLAUDE_PLUGIN_DATA: dataDir },
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.on('close', (code) => resolve({ code, out }));
    if (input !== undefined) child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
    else child.stdin.end();
  });
}

function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-data-'));
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-cwd-')));
  return { dataDir, cwd };
}

function lines(dataDir) {
  const dir = path.join(dataDir, 'events');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((f) =>
    fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
}

const prompt = (cwd, s = 'sess-1') => ({ session_id: s, cwd, hook_event_name: 'UserPromptSubmit', prompt: 'Fix the login bug' });

test('logs nothing while tracking is off', async () => {
  const { dataDir, cwd } = setup();
  const r = await run(HOOK, { dataDir, input: prompt(cwd) });
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
  assert.equal(lines(dataDir).length, 0);
});

test('logs a prompt with project, cwd and text when on, and prints nothing', async () => {
  const { dataDir, cwd } = setup();
  updateState(dataDir, (s) => { s.tracking = true; });
  const r = await run(HOOK, { dataDir, input: prompt(cwd) });
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
  const [ev] = lines(dataDir);
  assert.equal(ev.e, 'prompt');
  assert.equal(ev.s, 'sess-1');
  assert.equal(ev.p, cwd);
  assert.equal(ev.x, 'Fix the login bug');
});

test('a repo with a remote also records its folder, so earlier folder work joins it', async () => {
  const { dataDir, cwd } = setup();
  updateState(dataDir, (s) => { s.tracking = true; });
  fs.mkdirSync(path.join(cwd, '.git'));
  fs.writeFileSync(path.join(cwd, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:acme/shop.git\n');
  await run(HOOK, { dataDir, input: prompt(cwd) });
  const [ev] = lines(dataDir);
  assert.equal(ev.p, 'github.com/acme/shop');
  assert.equal(ev.r, cwd);
});

test('ignored projects log nothing', async () => {
  const { dataDir, cwd } = setup();
  updateState(dataDir, (s) => { s.tracking = true; s.ignored = [resolveProject(cwd).id]; });
  await run(HOOK, { dataDir, input: prompt(cwd) });
  assert.equal(lines(dataDir).length, 0);
});

test('bad input never fails the hook and is logged to errors.log', async () => {
  const { dataDir } = setup();
  const r = await run(HOOK, { dataDir, input: 'not json' });
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
  assert.match(fs.readFileSync(path.join(dataDir, 'errors.log'), 'utf8'), /\[hook\]/);
});

test('concurrent hooks from many sessions write whole lines', async () => {
  const { dataDir, cwd } = setup();
  updateState(dataDir, (s) => { s.tracking = true; });
  const big = 'x'.repeat(1900);
  await Promise.all(Array.from({ length: 30 }, (_, i) =>
    run(HOOK, { dataDir, input: { ...prompt(cwd, `s${i}`), prompt: big } })));
  const evs = lines(dataDir);
  assert.equal(evs.length, 30);
  assert.equal(new Set(evs.map((e) => e.s)).size, 30);
});

test('start turns tracking on and status reports it', async () => {
  const { dataDir, cwd } = setup();
  const start = await run(CLI, { dataDir, args: ['start', '--data', dataDir], cwd });
  assert.equal(start.code, 0);
  assert.match(start.out, /tracking is ON/);
  await run(HOOK, { dataDir, input: prompt(cwd) });
  await run(HOOK, { dataDir, input: { session_id: 'sess-1', cwd, hook_event_name: 'Stop' } });
  const status = await run(CLI, { dataDir, args: ['status', '--data', dataDir], cwd });
  assert.match(status.out, /Tracking: ON/);
  assert.match(status.out, /Fix the login bug/);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(dataDir).mode & 0o777, 0o700);
  }
});
