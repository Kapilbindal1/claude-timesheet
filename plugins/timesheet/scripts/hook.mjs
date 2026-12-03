import { resolveDataDir, logError } from '../lib/paths.mjs';
import { readState } from '../lib/store.mjs';
import { appendEvent } from '../lib/events.mjs';
import { resolveProject, pathId } from '../lib/project.mjs';
import { syncStatuslineFiles } from '../lib/user-settings.mjs';
import { refreshReviewFlag } from '../lib/review-flag.mjs';
import { purgeOldLogs } from '../lib/purge.mjs';

const T0 = Date.now();
const EVENTS = {
  UserPromptSubmit: 'prompt',
  Stop: 'stop',
  PostToolUse: 'beat',
  SessionStart: 'start',
  SessionEnd: 'end',
};
const PROMPT_MAX = 2000;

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
    }
    if (kind === 'start' && input.source) ev.src = input.source;
    if (kind === 'end' && input.reason) ev.r = input.reason;
    appendEvent(dataDir, ev);
  } catch (err) {
    if (dataDir) logError(dataDir, 'hook', err);
  }
}

main().finally(() => process.exit(0));
