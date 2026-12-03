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

test('stop keeps the start of the reply without secrets; edits keep the file; only real waits are logged', async () => {
  const { dataDir, cwd } = setup();
  updateState(dataDir, (s) => { s.tracking = true; });
  const base = { session_id: 'sess-1', cwd };
  await run(HOOK, { dataDir, input: prompt(cwd) });
  await run(HOOK, { dataDir, input: { ...base, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(cwd, 'src', 'login.js'), old_string: 'SECRET CODE' } } });
  await run(HOOK, { dataDir, input: { ...base, hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: '/somewhere/else/notes.md', content: 'x' } } });
  await run(HOOK, { dataDir, input: { ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'cat secrets.txt' } } });
  await run(HOOK, { dataDir, input: { ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs permission' } });
  await run(HOOK, { dataDir, input: { ...base, hook_event_name: 'Notification', notification_type: 'idle_prompt' } });
  await run(HOOK, { dataDir, input: { ...base, hook_event_name: 'Stop', last_assistant_message: `Fixed the login bug.\n\npassword=hunter2hunter2 ${'y'.repeat(900)}` } });
  const evs = lines(dataDir);
  assert.deepEqual(evs.map((e) => e.e), ['prompt', 'beat', 'beat', 'beat', 'wait', 'stop']);
  assert.deepEqual(evs.slice(1, 4).map((e) => e.f), ['src/login.js', 'notes.md', undefined]);
  assert.doesNotMatch(JSON.stringify(evs), /SECRET CODE|secrets\.txt|hunter2|needs permission/);
  assert.match(evs[5].m, /^Fixed the login bug\. password=\[redacted\]/);
  assert.equal(evs[5].m.length, 600);
});

test('prompts sent by Claude Code itself are marked and their text is not kept', async () => {
  const { dataDir, cwd } = setup();
  updateState(dataDir, (s) => { s.tracking = true; });
  await run(HOOK, { dataDir, input: { ...prompt(cwd), prompt: '<agent-message from="abc">\n[Subagent hand-back] long report' } });
  const [ev] = lines(dataDir);
  assert.equal(ev.a, 1);
  assert.equal(ev.x, '');
});

test('settings, doctor and uninstall: change values, report health, and put user settings back', async () => {
  const { dataDir, cwd } = setup();
  const settingsFile = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json');
  const before = { statusLine: { type: 'command', command: 'echo mine' }, permissions: { allow: ['Bash(ls *)'] }, other: 1 };
  fs.writeFileSync(settingsFile, JSON.stringify(before));
  const cli = (...args) => run(CLI, { dataDir, args: [...args, '--data', dataDir], cwd });
  await cli('start');
  assert.match(fs.readFileSync(settingsFile, 'utf8'), /statusline\.mjs/);
  assert.match((await cli('settings', 'idle', '15')).out, /Idle gap set to 15 minutes/);
  assert.match((await cli('settings', 'days-off', 'sat', 'sun')).out, /Days off saved: Saturday, Sunday/);
  const bad = await cli('settings', 'idle', '500');
  assert.match(bad.out, /from 2 to 60/);
  assert.equal(fs.existsSync(path.join(dataDir, 'errors.log')), false);
  const doctor = (await cli('doctor')).out;
  assert.match(doctor, /✓ Tracking is on/);
  assert.match(doctor, /✓ Status line is installed/);
  assert.match(doctor, /✗ Google is not connected/);
  await run(HOOK, { dataDir, input: prompt(cwd) });
  await run(HOOK, { dataDir, input: { session_id: 'sess-1', cwd, hook_event_name: 'Stop' } });
  const out = (await cli('uninstall')).out;
  assert.match(out, /your earlier status line is back/);
  assert.match(out, /Tracking is off/);
  assert.match(out, /Not submitted yet/);
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')), before);
  fs.rmSync(settingsFile);
});
