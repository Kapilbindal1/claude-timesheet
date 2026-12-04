import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { updateState } from '../plugins/timesheet/lib/store.mjs';
import { localDate } from '../plugins/timesheet/lib/time.mjs';

export const HOOK = fileURLToPath(new URL('../plugins/timesheet/scripts/hook.mjs', import.meta.url));
export const CLI = fileURLToPath(new URL('../plugins/timesheet/scripts/cli.mjs', import.meta.url));
export const HOME = process.env.TIMESHEET_HOME;
export const MIN = 60000;

let n = 0;
export const dataDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ts-data-'));
// A project folder: a repository of its own, so its name stays clean however many tests make one.
export function project(name = 'shop') {
  const dir = path.join(HOME, 'code', `${process.pid}-${++n}`, name);
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  return dir;
}

export function run(script, { data, input, args = [], cwd, env = {} }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env: { ...process.env, CLAUDE_PLUGIN_DATA: data, ...env } });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(input === undefined ? '' : typeof input === 'string' ? input : JSON.stringify(input));
  });
}

export function lines(data) {
  const dir = path.join(data, 'events');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
}

export function dataWith(events) {
  const data = dataDir();
  updateState(data, (s) => { s.tracking = true; });
  fs.mkdirSync(path.join(data, 'events'));
  for (const ev of events) fs.appendFileSync(path.join(data, 'events', `${localDate(ev.t)}.jsonl`), JSON.stringify({ v: 2, ...ev }) + '\n');
  return data;
}

// One turn: a prompt typed in `home` (a project folder, or '' for none), tool calls, then the reply.
export function turn(s, home, t, mins, x, { edits = {}, reads = {}, reply = '' } = {}) {
  const out = [{ t, e: 'prompt', s, p: home, c: home || HOME, x }];
  let at = t + 1000;
  for (const [dir, files] of Object.entries(edits)) for (const f of files) out.push({ t: at += 1000, e: 'beat', s, p: home, ...(dir !== home ? { d: dir } : {}), w: 1, f });
  for (const [dir, count] of Object.entries(reads)) for (let i = 0; i < count; i++) out.push({ t: at += 1000, e: 'beat', s, p: home, ...(dir !== home ? { d: dir } : {}) });
  out.push({ t: t + mins * MIN, e: 'stop', s, p: home, ...(reply ? { m: reply } : {}) });
  return out;
}
