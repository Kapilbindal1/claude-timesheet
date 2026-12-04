import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { updateState } from '../plugins/timesheet/lib/store.mjs';
import { HOOK, CLI, HOME, dataDir, project, run as runIn, lines } from './helpers.mjs';

const run = (script, { dataDir: data, ...rest }) => runIn(script, { data, ...rest });
const setup = () => ({ dataDir: dataDir(), cwd: project() });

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

test('a tool call records the project of the file it touched, from a session started anywhere', async () => {
  const dataDir_ = dataDir();
  const shop = project('shop');
  const docs = project('docs');
  updateState(dataDir_, (s) => { s.tracking = true; s.ignored = [docs]; });
  const base = { session_id: 'u1', cwd: HOME, hook_event_name: 'PostToolUse' };
  await run(HOOK, { dataDir: dataDir_, input: { session_id: 'u1', cwd: HOME, hook_event_name: 'UserPromptSubmit', prompt: 'fix the cart in shop' } });
  await run(HOOK, { dataDir: dataDir_, input: { ...base, tool_name: 'Read', tool_input: { file_path: path.join(shop, 'cart.js') } } });
  await run(HOOK, { dataDir: dataDir_, input: { ...base, tool_name: 'Edit', tool_input: { file_path: path.join(shop, 'src', 'cart.js') } } });
  await run(HOOK, { dataDir: dataDir_, input: { ...base, tool_name: 'Bash', tool_input: { command: `cd ${shop} && npm test -- --secret=abc` } } });
  await run(HOOK, { dataDir: dataDir_, input: { ...base, tool_name: 'Bash', tool_input: { command: 'date' } } });
  await run(HOOK, { dataDir: dataDir_, input: { ...base, tool_name: 'Edit', tool_input: { file_path: path.join(docs, 'private.md') } } });
  const evs = lines(dataDir_);
  assert.deepEqual(evs.map((e) => [e.e, e.p, e.d, e.w, e.f]), [
    ['prompt', '', undefined, undefined, undefined],
    ['beat', '', shop, undefined, undefined],
    ['beat', '', shop, 1, 'src/cart.js'],
    ['beat', '', shop, undefined, undefined],
    ['beat', '', undefined, undefined, undefined],
  ]);
  assert.doesNotMatch(JSON.stringify(evs), /npm test|secret|private\.md/);
});

test('ignored projects log nothing', async () => {
  const { dataDir, cwd } = setup();
  updateState(dataDir, (s) => { s.tracking = true; s.ignored = [cwd]; });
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
  assert.deepEqual(evs.slice(1, 4).map((e) => [e.f, e.d]), [['src/login.js', undefined], ['notes.md', ''], [undefined, undefined]]);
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

test('doctor, idle gap and uninstall: report health, change the gap, and put user settings back', async () => {
  const { dataDir, cwd } = setup();
  const settingsFile = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json');
  const before = { statusLine: { type: 'command', command: 'echo mine' }, permissions: { allow: ['Bash(ls *)'] }, other: 1 };
  fs.writeFileSync(settingsFile, JSON.stringify({ ...before, permissions: { allow: ['Bash(ls *)', 'mcp__plugin_timesheet_timesheet__*'] } }));
  const cli = (...args) => run(CLI, { dataDir, args: [...args, '--data', dataDir], cwd, env: { TIMESHEET_CLAUDE_BIN: process.execPath } });
  await cli('start');
  assert.match(fs.readFileSync(settingsFile, 'utf8'), /statusline\.mjs/);
  assert.doesNotMatch(fs.readFileSync(settingsFile, 'utf8'), /mcp__plugin_timesheet/);
  assert.match((await cli('idle', '15')).out, /Idle gap set to 15 minutes/);
  assert.match((await cli('idle', '500')).out, /from 2 to 60/);
  assert.equal(fs.existsSync(path.join(dataDir, 'errors.log')), false);
  const doctor = (await cli('doctor')).out;
  assert.match(doctor, /✓ Tracking is on/);
  assert.match(doctor, /✓ Status line is installed/);
  assert.match(doctor, /✓ Claude Code can be started in the background/);
  assert.match(doctor, /Idle gap: 15 minutes/);
  await run(HOOK, { dataDir, input: prompt(cwd) });
  await run(HOOK, { dataDir, input: { session_id: 'sess-1', cwd, hook_event_name: 'Stop' } });
  const out = (await cli('uninstall')).out;
  assert.match(out, /your earlier status line is back/);
  assert.match(out, /Tracking is off/);
  assert.match(out, /Not in a timesheet yet/);
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')), before);
  fs.rmSync(settingsFile);
});

test('ignore and ignore undo: the project stops being tracked, then comes back', async () => {
  const { dataDir, cwd } = setup();
  updateState(dataDir, (s) => { s.tracking = true; });
  const cli = (...args) => run(CLI, { dataDir, args: [...args, '--data', dataDir], cwd });
  assert.match((await cli('ignore')).out, /^Ignored: /);
  assert.match((await cli('ignore')).out, /already ignored/);
  await run(HOOK, { dataDir, input: prompt(cwd) });
  assert.equal(lines(dataDir).length, 0);
  assert.match((await cli('ignore', 'undo')).out, /Tracking .* again/);
  await run(HOOK, { dataDir, input: prompt(cwd) });
  assert.equal(lines(dataDir).length, 1);
  assert.match((await run(CLI, { dataDir, args: ['ignore', '--data', dataDir], cwd: HOME })).out, /not a project/);
});

test('a session ending starts the background run, which writes the work into the project it touched', async () => {
  const dataDir_ = dataDir();
  const shop = project('shop');
  const fake = path.join(dataDir_, 'fake-claude.mjs');
  fs.writeFileSync(fake, `#!/usr/bin/env node
let s = '';
process.stdin.on('data', (c) => { s += c; }).on('end', () => {
  const input = JSON.parse(s.slice(s.indexOf('{', s.indexOf('## The work to group'))));
  const out = { projects: input.projects.map((p) => ({ project: p.project, features: [{ feature: 'new', title: 'Build the cart', description: 'Built it.', type: 'feature', confidence: 'high', segments: p.segments.map((x) => x.id) }] })) };
  process.stdout.write(JSON.stringify({ result: JSON.stringify(out) }));
});
`, { mode: 0o755 });
  updateState(dataDir_, (s) => { s.tracking = true; });
  const env = { TIMESHEET_CLAUDE_BIN: fake };
  const base = { session_id: 'u1', cwd: HOME };
  await run(HOOK, { dataDir: dataDir_, env, input: { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'build the cart' } });
  await run(HOOK, { dataDir: dataDir_, env, input: { ...base, hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: path.join(shop, 'cart.js') } } });
  await new Promise((r) => setTimeout(r, 1100));
  await run(HOOK, { dataDir: dataDir_, env, input: { ...base, hook_event_name: 'Stop', last_assistant_message: 'Built it.' } });
  const end = await run(HOOK, { dataDir: dataDir_, env, input: { ...base, hook_event_name: 'SessionEnd', reason: 'clear' } });
  assert.equal(end.out, '');
  const month = new Date().toISOString().slice(0, 4);
  let file = null;
  for (let i = 0; i < 50 && !file; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try { file = fs.readdirSync(path.join(shop, '.timesheet')).find((f) => f.startsWith(month) && f.endsWith('.csv')) || null; } catch {}
  }
  assert.ok(file, 'the sheet was written');
  assert.match(fs.readFileSync(path.join(shop, '.timesheet', file), 'utf8'), /Build the cart,Built it\.,Feature,0\.00,0\.25/);
  assert.equal(fs.existsSync(path.join(dataDir_, 'errors.log')), false);
});

test('start removes the Google sign-in left by an earlier version and says so once', async () => {
  const data = dataDir();
  fs.writeFileSync(path.join(data, 'google.json'), '{"backend":"file","email":"a@b.c"}');
  fs.writeFileSync(path.join(data, 'google-token.json'), '{"refreshToken":"x"}');
  const first = (await runIn(CLI, { data, args: ['start'], cwd: project() })).out;
  assert.match(first, /Google sign-in from the earlier version was removed/);
  assert.equal(fs.existsSync(path.join(data, 'google.json')), false);
  assert.equal(fs.existsSync(path.join(data, 'google-token.json')), false);
  const second = (await runIn(CLI, { data, args: ['start'], cwd: project() })).out;
  assert.doesNotMatch(second, /Google sign-in/);
});
