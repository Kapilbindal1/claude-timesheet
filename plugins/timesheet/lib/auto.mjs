import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readState, updateState, readDraft, writeDraft } from './store.mjs';
import { ReviewError, startReview, tableFor, editReview, buildRows } from './review.mjs';
import { submitReview, recoverEarlierSubmit, segmentsAwaitingConfirmation } from './submit.mjs';
import { readLink } from './google/account.mjs';
import { logError } from './paths.mjs';

const HOUR = 3600000;
export const AUTO_MIN_HOURS = 1;
export const AUTO_MAX_HOURS = 168;
const RETRY_MS = HOUR;
const LOCK_STALE_MS = 30 * 60000;
const OPEN_REVIEW_MS = 2 * HOUR;
const CLASSIFY_TIMEOUT_MS = 15 * 60000;
const CLASSIFIER_TOOLS = 'mcp__plugin_timesheet_timesheet__classifier_input,mcp__plugin_timesheet_timesheet__classifier_save';

export const autoHours = (state) => {
  const h = Number(state.settings.autoHours);
  return Number.isFinite(h) && h > 0 ? h : 0;
};

// When the next automatic submit is due, or null when it is off or the clock has not started.
export function nextAutoAt(state) {
  const hours = autoHours(state);
  if (!hours || !state.auto?.since) return null;
  return state.auto.retryAt || state.auto.since + hours * HOUR;
}

export const autoDue = (state, now = Date.now()) => {
  const at = nextAutoAt(state);
  return at !== null && now >= at;
};

// Called by the hooks. The clock starts the first time the plugin is used; a run that was just
// started is not started again for a while, even if it has not finished.
export function claimAutoRun(dataDir, now = Date.now()) {
  const state = readState(dataDir);
  if (!autoHours(state)) return false;
  if (!state.auto?.since) {
    updateState(dataDir, (s) => { s.auto = { ...(s.auto || {}), since: now }; });
    return false;
  }
  if (!autoDue(state, now)) return false;
  updateState(dataDir, (s) => { s.auto = { ...s.auto, retryAt: now + RETRY_MS / 4 }; });
  return true;
}

// The decisions a submit makes by itself: work nobody grouped gets a default row, and work the
// classifier placed in another project is moved there.
export function settleReview(dataDir) {
  tableFor(dataDir);
  try { editReview(dataDir, { action: 'join' }); } catch (err) { if (!(err instanceof ReviewError)) throw err; }
  const draft = readDraft(dataDir);
  draft.knownProjects = readState(dataDir).renames;
  return buildRows(draft);
}

// Settles the open review and takes rows that look personal or unclear out of it. They stay
// pending and are asked about at the next /timesheet:submit. Returns the rows held back.
export function holdBack(dataDir, now = Date.now()) {
  const held = settleReview(dataDir).filter((r) => r.personal);
  if (!held.length) return held;
  const draft = readDraft(dataDir);
  const ids = held.flatMap((r) => r.segments.map((s) => s.id));
  for (const id of ids) { delete draft.segments[id]; delete draft.assign[id]; }
  writeDraft(dataDir, draft);
  updateState(dataDir, (s) => { for (const id of ids) s.parked[id] = { at: now }; });
  return held;
}

// Groups the open review with the feature-classifier agent, in a Claude Code run of its own.
export function classifyWithClaude(dataDir) {
  return new Promise((resolve, reject) => {
    const args = ['-p', '--agent', 'timesheet:feature-classifier', '--model', 'sonnet', '--allowedTools', CLASSIFIER_TOOLS, '--no-session-persistence'];
    let child;
    try {
      child = spawn(process.env.TIMESHEET_CLAUDE_BIN || 'claude', args, {
        cwd: dataDir,
        env: { ...process.env, TIMESHEET_AUTO: '1', TIMESHEET_DATA: dataDir },
        shell: process.platform === 'win32',
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'pipe'],
      });
    } catch (err) {
      reject(err);
      return;
    }
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('The grouping run took too long and was stopped.')); }, CLASSIFY_TIMEOUT_MS);
    child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-500); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Claude Code ended with code ${code}. ${stderr.trim()}`));
    });
    child.stdin.on('error', () => {});
    child.stdin.end('Classify the pending timesheet work.');
  });
}

const lockPath = (dataDir) => path.join(dataDir, 'auto.lock');

function takeLock(dataDir, now) {
  const file = lockPath(dataDir);
  try {
    if (now - fs.statSync(file).mtimeMs < LOCK_STALE_MS) return false;
    fs.unlinkSync(file);
  } catch {}
  try { fs.writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 }); return true; } catch { return false; }
}

function record(dataDir, now, last) {
  updateState(dataDir, (s) => {
    const retry = Math.min(RETRY_MS, (autoHours(s) || 1) * HOUR);
    s.auto = {
      since: last.ok ? now : s.auto?.since || now,
      retryAt: last.ok ? null : now + retry,
      last: { at: now, ...last },
    };
  });
  return last;
}

// One automatic submit: everything pending and finished is grouped and written to the sheet.
// Rows that look personal or unclear are held back until the user runs /timesheet:submit.
export async function runAuto(dataDir, { now = Date.now(), classify = classifyWithClaude, fetchImpl = fetch } = {}) {
  if (!takeLock(dataDir, now)) return { ok: false, reason: 'busy' };
  const reviewFile = path.join(dataDir, 'review.json');
  const clear = () => { try { fs.unlinkSync(reviewFile); } catch {} };
  try {
    if (!readLink(dataDir)?.backend) return record(dataDir, now, { ok: false, reason: 'signin' });
    const open = readDraft(dataDir);
    if (open && !open.auto) {
      let age = Infinity;
      try { age = now - fs.statSync(reviewFile).mtimeMs; } catch {}
      if (age < OPEN_REVIEW_MS) return record(dataDir, now, { ok: false, reason: 'review-open' });
    }
    try { await recoverEarlierSubmit(dataDir, fetchImpl); } catch {}

    const exclude = new Set([...segmentsAwaitingConfirmation(dataDir), ...Object.keys(readState(dataDir).parked)]);
    const started = startReview(dataDir, now, exclude, { fresh: true, includeLive: false, auto: true });
    if (!started.segments) {
      clear();
      return record(dataDir, now, { ok: true, written: 0, minutes: 0, held: 0 });
    }

    try { await classify(dataDir); } catch (err) { logError(dataDir, 'auto classify', err); }

    // Work the classifier did not group stays pending for the next run.
    let draft = readDraft(dataDir);
    for (const id of Object.keys(draft.segments)) if (!draft.assign[id]) delete draft.segments[id];
    if (!Object.keys(draft.segments).length) {
      clear();
      return record(dataDir, now, { ok: false, reason: 'grouping' });
    }
    draft.classified = true;
    writeDraft(dataDir, draft);

    const held = holdBack(dataDir, now);
    draft = readDraft(dataDir);
    if (!Object.keys(draft.segments).length) {
      clear();
      return record(dataDir, now, { ok: true, written: 0, minutes: 0, held: held.length });
    }

    const r = await submitReview(dataDir, { fetchImpl, now });
    if (r.failure) {
      logError(dataDir, 'auto submit', r.failure);
      return record(dataDir, now, { ok: false, reason: r.failure.signInNeeded ? 'signin' : 'google', written: r.written, held: held.length });
    }
    return record(dataDir, now, { ok: true, written: r.written, minutes: Math.round(r.hours * 60), held: held.length });
  } catch (err) {
    if (!err.signInNeeded && !err.offline) logError(dataDir, 'auto', err);
    return record(dataDir, now, { ok: false, reason: err.signInNeeded ? 'signin' : err.offline ? 'offline' : 'error' });
  } finally {
    try { fs.unlinkSync(lockPath(dataDir)); } catch {}
  }
}
