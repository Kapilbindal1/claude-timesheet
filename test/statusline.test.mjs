import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../plugins/timesheet/scripts/cli.mjs', import.meta.url));
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').trim();

function setup(settings) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-data-'));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-cfg-'));
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-cwd-')));
  if (settings) fs.writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify(settings));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir };
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args, '--data', dataDir], { env, cwd, encoding: 'utf8' });
  const settingsNow = () => JSON.parse(fs.readFileSync(path.join(configDir, 'settings.json'), 'utf8'));
  const render = (input = { cwd }) => {
    const command = settingsNow().statusLine.command;
    const t0 = Date.now();
    const r = spawnSync(command, { shell: true, input: JSON.stringify(input), encoding: 'utf8', env });
    return { out: strip(r.stdout), code: r.status, ms: Date.now() - t0 };
  };
  return { dataDir, configDir, cwd, cli, settingsNow, render };
}

test('start installs the status line when none exists and keeps other settings', () => {
  const t = setup({ model: 'opus' });
  const r = t.cli('start');
  assert.match(r.stdout, /Status line: the bottom of Claude Code/);
  const s = t.settingsNow();
  assert.equal(s.model, 'opus');
  assert.deepEqual(s.permissions.allow, ['mcp__plugin_timesheet_timesheet__*']);
  assert.equal(s.statusLine.type, 'command');
  assert.equal(t.render().out, '● Timesheet active');
});

test('shows inactive when tracking is off, and for ignored projects', () => {
  const t = setup();
  t.cli('start');
  const state = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'state.json'), 'utf8'));
  state.ignored = [t.cwd];
  fs.writeFileSync(path.join(t.dataDir, 'state.json'), JSON.stringify(state));
  assert.equal(t.render().out, '○ Timesheet inactive · ignored project');
  t.cli('off');
  assert.equal(t.render().out, '○ Timesheet inactive');
});

test('an existing status line is combined automatically and kept on later starts', () => {
  const t = setup({ statusLine: { type: 'command', command: 'echo my-line', padding: 1 }, permissions: { allow: ['Bash(ls *)'] } });
  const r = t.cli('start');
  assert.match(r.stdout, /added to the end of your existing status line/);
  const s = t.settingsNow();
  assert.equal(s.statusLine.padding, 1);
  assert.deepEqual(s.permissions.allow, ['Bash(ls *)', 'mcp__plugin_timesheet_timesheet__*']);
  assert.equal(t.render().out, 'my-line  │  ● Timesheet active');
  const again = t.cli('start');
  assert.doesNotMatch(again.stdout, /Status line|Permissions/);
  assert.equal(t.render().out, 'my-line  │  ● Timesheet active');
});

test('the user can switch to only the Timesheet indicator', () => {
  const t = setup({ statusLine: { type: 'command', command: 'echo my-line' } });
  t.cli('start');
  t.cli('statusline', 'replace');
  assert.equal(t.render().out, '● Timesheet active');
});

test('invalid settings.json is left untouched', () => {
  const t = setup();
  fs.writeFileSync(path.join(t.configDir, 'settings.json'), '{ broken');
  const r = t.cli('start');
  assert.match(r.stdout, /Status line not installed/);
  assert.equal(fs.readFileSync(path.join(t.configDir, 'settings.json'), 'utf8'), '{ broken');
});

test('status line renders well under 100 ms', () => {
  const t = setup();
  t.cli('start');
  t.render();
  const times = Array.from({ length: 5 }, () => t.render().ms).sort((a, b) => a - b);
  assert.ok(times[2] < 100, `median ${times[2]} ms`);
});

test('shows "review needed" for held-back work and "sign-in needed" when the automatic submit could not sign in', () => {
  const t = setup();
  t.cli('start');
  const file = path.join(t.dataDir, 'state.json');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const write = (extra) => fs.writeFileSync(file, JSON.stringify({ ...state, ...extra }));
  write({ reviewFlag: { date: '2026-12-03', needed: true } });
  assert.equal(t.render().out, '● Timesheet active');
  write({ parked: { s_x: { at: 1 } } });
  assert.equal(t.render().out, '● Timesheet active (review needed)');
  write({ auto: { since: 1, last: { at: 2, ok: false, reason: 'signin' } } });
  assert.equal(t.render().out, '● Timesheet active (sign-in needed)');
  write({ settings: { ...state.settings, autoHours: 0 }, reviewFlag: { date: '2026-12-03', needed: true } });
  assert.equal(t.render().out, '● Timesheet active (review needed)');
  t.cli('off');
  assert.equal(t.render().out, '○ Timesheet inactive (review needed)');
});
