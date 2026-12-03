import { resolveDataDir, logError } from '../lib/paths.mjs';
import { readState } from '../lib/store.mjs';
import { appendEvent } from '../lib/events.mjs';
import { resolveProject, pathId } from '../lib/project.mjs';
import { syncStatuslineFiles } from '../lib/user-settings.mjs';
import { refreshReviewFlag } from '../lib/review-flag.mjs';
import { purgeOldLogs } from '../lib/purge.mjs';
import { redact } from '../lib/redact.mjs';
import { isAutoPrompt } from '../lib/blocks.mjs';
import path from 'node:path';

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

// The file an edit tool changed, relative to the project when it is inside it.
function editedFile(input, root) {
  if (!EDIT_TOOLS.has(input.tool_name)) return null;
  const file = input.tool_input?.file_path || input.tool_input?.notebook_path;
  if (typeof file !== 'string' || !file) return null;
  const rel = path.relative(root, path.resolve(root, file));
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

async function main() {
  let dataDir;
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
    if (kind === 'start' || kind === 'stop') {
      try { refreshReviewFlag(dataDir, T0); } catch (err) { logError(dataDir, 'review flag', err); }
    }
    const state = readState(dataDir);
    if (!state.tracking) return;
    const cwd = input.cwd || process.cwd();
    const project = resolveProject(cwd);
    if (state.ignored.includes(project.id)) return;
    const ev = { v: 1, t: T0, e: kind, s: input.session_id, p: project.id };
    if (kind === 'prompt') {
      ev.n = project.name;
      ev.c = cwd;
      const root = pathId(project.root);
      if (root !== project.id) ev.r = root;
      ev.x = String(input.prompt ?? '').slice(0, PROMPT_MAX);
      if (isAutoPrompt(ev)) { ev.a = 1; ev.x = ''; }
    }
    if (kind === 'stop' && typeof input.last_assistant_message === 'string') {
      const reply = redact(input.last_assistant_message).replace(/\s+/g, ' ').trim().slice(0, REPLY_MAX);
      if (reply) ev.m = reply;
    }
    if (kind === 'beat') {
      const file = editedFile(input, project.root);
      if (file) ev.f = file;
    }
    if (kind === 'start' && input.source) ev.src = input.source;
    if (kind === 'end' && input.reason) ev.r = input.reason;
    appendEvent(dataDir, ev);
  } catch (err) {
    if (dataDir) logError(dataDir, 'hook', err);
  }
}

main().finally(() => process.exit(0));
