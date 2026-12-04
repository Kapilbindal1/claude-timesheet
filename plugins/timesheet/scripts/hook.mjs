import { resolveDataDir, logError } from '../lib/paths.mjs';
import { readState, isPaused } from '../lib/store.mjs';
import { appendEvent } from '../lib/events.mjs';
import { projectRoot, currentBranch } from '../lib/project.mjs';
import { syncStatuslineFiles } from '../lib/user-settings.mjs';
import { purgeOldLogs } from '../lib/purge.mjs';
import { redact } from '../lib/redact.mjs';
import { isAutoPrompt } from '../lib/blocks.mjs';
import { claimSync } from '../lib/sync.mjs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const T0 = Date.now();
const EVENTS = {
  UserPromptSubmit: 'prompt',
  Stop: 'stop',
  PostToolUse: 'beat',
  SessionStart: 'start',
  SessionEnd: 'end',
  Notification: 'wait',
};
const PROMPT_MAX = 2000;
const REPLY_MAX = 600;
const WAITING = new Set(['permission_prompt', 'elicitation_dialog']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

// The file or folder a tool call worked on. For a shell command, the first path in it that belongs
// to a project (the command itself is never stored).
function toolTarget(input, cwd) {
  const t = input.tool_input || {};
  for (const key of ['file_path', 'notebook_path', 'path']) if (typeof t[key] === 'string' && t[key]) return t[key];
  if (typeof t.command !== 'string') return null;
  const paths = t.command.match(/(?:^|[\s"'=(])((?:~|\/)[^\s"'`;|&<>()]+)/g) || [];
  for (const raw of paths.slice(0, 6)) {
    const p = raw.replace(/^[\s"'=(]/, '');
    if (p.length > 1 && projectRoot(p, cwd)) return p;
  }
  return null;
}

// An edited file, relative to its project.
function editedFile(input, root, cwd) {
  if (!EDIT_TOOLS.has(input.tool_name)) return null;
  const file = input.tool_input?.file_path || input.tool_input?.notebook_path;
  if (typeof file !== 'string' || !file) return null;
  const rel = root ? path.relative(root, path.resolve(cwd, file)) : '';
  const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  return (inside ? rel.split(path.sep).join('/') : path.basename(file)).slice(0, 200);
}

function readStdin() {
  return new Promise((resolve) => {
    let buf = '';
    const timer = setTimeout(() => resolve(buf), 3000);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { buf += c; });
    process.stdin.on('end', () => { clearTimeout(timer); resolve(buf); });
    process.stdin.on('error', () => { clearTimeout(timer); resolve(buf); });
  });
}

// Starts the background run that writes finished work to the timesheets, when one is due.
// It is fully detached, so it never holds up a prompt and outlives a session that is closing.
function startSync(dataDir) {
  if (!claimSync(dataDir, T0)) return;
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
  const child = spawn(process.execPath, [cli, 'sync', '--auto', '--data', dataDir], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', (err) => logError(dataDir, 'sync start', err));
  child.unref();
}

async function main() {
  let dataDir;
  // Claude Code runs started by the automatic submit are not work and are not tracked.
  if (process.env.TIMESHEET_AUTO) return;
  try {
    dataDir = resolveDataDir();
    const input = JSON.parse(await readStdin());
    const kind = EVENTS[input.hook_event_name];
    if (!kind || typeof input.session_id !== 'string') return;
    if (kind === 'wait' && !WAITING.has(input.notification_type)) return;
    if (kind === 'start') {
      try { purgeOldLogs(dataDir, T0); } catch (err) { logError(dataDir, 'purge', err); }
      try { syncStatuslineFiles(dataDir, { onlyIfInstalled: true }); } catch (err) { logError(dataDir, 'statusline sync', err); }
    }
    const state = readState(dataDir);
    if (state.tracking && !isPaused(state, T0)) record(dataDir, state, input, kind);
    if (kind === 'start' || kind === 'end') {
      try { startSync(dataDir); } catch (err) { logError(dataDir, 'sync start', err); }
    }
  } catch (err) {
    if (dataDir) logError(dataDir, 'hook', err);
  }
}

function record(dataDir, state, input, kind) {
  const cwd = input.cwd || process.cwd();
  const home = projectRoot(cwd, cwd) || '';
  const ev = { v: 2, t: T0, e: kind, s: input.session_id, p: home };
  if (kind === 'beat') {
    const target = toolTarget(input, cwd);
    const dir = target ? projectRoot(target, cwd) || '' : home;
    if (dir !== home) ev.d = dir;
    if (EDIT_TOOLS.has(input.tool_name)) ev.w = 1;
    const file = editedFile(input, dir, cwd);
    if (file) ev.f = file;
    if (state.ignored.includes(dir)) return;
  } else if (state.ignored.includes(home)) return;
  if (kind === 'prompt') {
    ev.c = cwd;
    const branch = currentBranch(cwd);
    if (branch) ev.b = branch;
    ev.x = String(input.prompt ?? '').slice(0, PROMPT_MAX);
    if (isAutoPrompt(ev)) { ev.a = 1; ev.x = ''; }
  }
  if (kind === 'stop' && typeof input.last_assistant_message === 'string') {
    const reply = redact(input.last_assistant_message).replace(/\s+/g, ' ').trim().slice(0, REPLY_MAX);
    if (reply) ev.m = reply;
  }
  if (kind === 'start' && input.source) ev.src = input.source;
  if (kind === 'end' && input.reason) ev.r = input.reason;
  appendEvent(dataDir, ev);
}

main().finally(() => process.exit(0));
