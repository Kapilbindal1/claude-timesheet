import { dropOldSignIn } from './old-signin.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { readState, updateState, readSubmitted, readFeatures, readUnmatched, readJsonFile, writeJsonAtomic } from './store.mjs';
import { pendingSegments, isOwnCommand } from './pending.mjs';
import { makeContext, makePages, pageInput, applyPage, classifyWithClaude } from './classify.mjs';
import { readSheet, sheetRows, upsertRow, writeSheet } from './csv.mjs';
import { projectName } from './project.mjs';
import { purgeOldLogs } from './purge.mjs';
import { logError } from './paths.mjs';
import { localDate, unionMs } from './time.mjs';

const HOUR = 3600000;
const CLAIM_MS = 2 * 60000;
const RETRY_MS = 15 * 60000;
const LOCK_STALE_MS = 15 * 60000;
const UNMATCHED_MAX = 200;
const JOURNAL = 'sync-journal.json';

const journalPath = (d) => path.join(d, JOURNAL);
const round2 = (h) => Math.round(h * 100) / 100;
// Logged time is real time rounded up to the next 15 minutes.
export const quarterUp = (h) => Math.max(0.25, Math.ceil(Math.round(h * 60) / 15) / 4);

// Called by the hooks at session start and end. A background run is started at most once an hour
// (counted from the last run that had work to group), and not twice within two minutes.
export function claimSync(dataDir, now = Date.now()) {
  const sync = readState(dataDir).sync;
  if (now - (sync.claimAt || 0) < CLAIM_MS) return false;
  if (now - (sync.groupedAt || 0) < HOUR) return false;
  if (sync.retryAt && now < sync.retryAt) return false;
  updateState(dataDir, (s) => { s.sync = { ...s.sync, claimAt: now }; });
  return true;
}

const lockPath = (dataDir) => path.join(dataDir, 'sync.lock');

function takeLock(dataDir, now) {
  const file = lockPath(dataDir);
  try {
    if (now - fs.statSync(file).mtimeMs < LOCK_STALE_MS) return false;
    fs.unlinkSync(file);
  } catch {}
  try { fs.writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 }); return true; } catch { return false; }
}

export const syncRunning = (dataDir, now = Date.now()) => {
  try { return now - fs.statSync(lockPath(dataDir)).mtimeMs < LOCK_STALE_MS; } catch { return false; }
};

// Writes a planned set of rows. Every row carries its final values, so running this twice after an
// interruption gives the same sheets, with no duplicate rows and no doubled hours.
export function applyJournal(dataDir) {
  const journal = readJsonFile(journalPath(dataDir));
  if (!journal) return 0;
  const groups = new Map();
  for (const w of journal.writes) {
    const key = `${w.root}\u0000${w.month}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  }
  for (const list of groups.values()) {
    const { root, month } = list[0];
    const sheet = readSheet(dataDir, root, month);
    for (const w of list) upsertRow(sheet, w.id, w.fields);
    writeSheet(dataDir, root, month, sheet);
  }
  const done = readSubmitted(dataDir);
  const at = Date.now();
  for (const s of journal.segments) done.segments[s.id] = { end: s.end, entry: s.entry, at };
  writeJsonAtomic(path.join(dataDir, 'submitted.json'), done);
  writeJsonAtomic(path.join(dataDir, 'features.json'), { features: { ...readFeatures(dataDir), ...journal.features } });
  const seen = new Set();
  const unmatched = [...readUnmatched(dataDir), ...journal.unmatched].filter((u) => !seen.has(u.id) && seen.add(u.id)).slice(-UNMATCHED_MAX);
  writeJsonAtomic(path.join(dataDir, 'unmatched.json'), { items: unmatched });
  updateState(dataDir, (s) => { for (const w of journal.writes) s.projects[w.root] ||= { name: projectName(w.root) }; });
  fs.unlinkSync(journalPath(dataDir));
  return journal.writes.length;
}

function plan(dataDir, ctx, handled, now) {
  const groups = new Map();
  for (const [id, fid] of Object.entries(ctx.assign)) {
    const s = ctx.segs[id];
    const key = `${fid}|${s.date}`;
    if (!groups.has(key)) groups.set(key, { fid, date: s.date, segs: [] });
    groups.get(key).segs.push(s);
  }
  const sheets = new Map();
  const writes = [];
  const segments = [];
  const features = {};
  for (const g of groups.values()) {
    const f = ctx.features[g.fid];
    const month = g.date.slice(0, 7);
    const key = `${f.project}\u0000${month}`;
    if (!sheets.has(key)) sheets.set(key, sheetRows(readSheet(dataDir, f.project, month)));
    const id = `${g.fid}-${g.date}`;
    const old = sheets.get(key).find((r) => r.id === id);
    const add = round2(unionMs(g.segs.map((s) => [s.start, s.end])) / HOUR);
    const real = round2((old?.real || 0) + add);
    const logged = old ? round2(old.logged + Math.max(0, quarterUp(real) - quarterUp(old.real))) : quarterUp(real);
    writes.push({
      root: f.project,
      month,
      id,
      fields: {
        date: g.date,
        real,
        logged,
        ...(!old || !old.title || ctx.retitled.has(g.fid) ? { title: f.title } : {}),
        ...(!old || !old.type ? { type: f.type } : {}),
        ...(!old || ctx.described.has(g.fid) ? { description: f.description } : {}),
        ...(ctx.personal.has(g.fid) ? { check: 'personal?' } : {}),
      },
    });
    for (const s of g.segs) segments.push({ id: s.id, end: s.end, entry: id });
    features[g.fid] = { id: g.fid, project: f.project, title: f.title, description: f.description, type: f.type, ...(f.small ? { small: true } : {}), lastDate: [f.lastDate, g.date].filter(Boolean).sort().pop() };
  }
  for (const s of [...handled, ...ctx.unmatched]) segments.push({ id: s.id, end: s.end, entry: null });
  const unmatched = ctx.unmatched.map((s) => ({
    id: s.id, date: s.date, minutes: Math.max(1, Math.round((s.end - s.start) / 60000)), at: now,
    text: String(s.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 80),
  }));
  return { createdAt: now, writes, segments, features, unmatched };
}

// One run: every finished piece of tracked work is grouped into entries and written to the sheet
// of the project it belongs to. auto: a background run, which leaves sessions still in use alone.
export async function runSync(dataDir, { now = Date.now(), auto = false, classify = classifyWithClaude, timeoutMs } = {}) {
  if (!takeLock(dataDir, now)) return { ok: false, reason: 'busy' };
  const finish = (last, extra = {}) => {
    updateState(dataDir, (s) => { s.sync = { ...s.sync, ...extra, last: { at: now, ...last } }; });
    return last;
  };
  try {
    dropOldSignIn(dataDir);
    applyJournal(dataDir);
    const pending = pendingSegments(dataDir, now, { settledOnly: auto });
    const handled = pending.filter((s) => isOwnCommand(s.prompt));
    const work = pending.filter((s) => !isOwnCommand(s.prompt));
    if (!work.length) {
      if (handled.length) {
        writeJsonAtomic(journalPath(dataDir), { createdAt: now, writes: [], segments: handled.map((s) => ({ id: s.id, end: s.end, entry: null })), features: {}, unmatched: [] });
        applyJournal(dataDir);
      }
      return finish({ ok: true, rows: 0, minutes: 0 }, { retryAt: null });
    }

    const ctx = makeContext(work, { features: readFeatures(dataDir), knownRoots: Object.keys(readState(dataDir).projects), today: localDate(now) });
    let failure = null;
    const grouped = [];
    for (const ids of makePages(ctx)) {
      try {
        applyPage(ctx, ids, await classify(pageInput(ctx, ids), timeoutMs ? { timeoutMs } : {}));
        grouped.push(...ids);
      } catch (err) {
        failure = err;
        logError(dataDir, 'grouping', err);
        break;
      }
    }
    if (!grouped.length) return finish({ ok: false, reason: 'grouping', message: String(failure?.message || '').slice(0, 200) }, { retryAt: now + RETRY_MS });

    const journal = plan(dataDir, ctx, handled, now);
    writeJsonAtomic(journalPath(dataDir), journal);
    applyJournal(dataDir);
    try { purgeOldLogs(dataDir, now, { force: true }); } catch (err) { logError(dataDir, 'purge', err); }
    const minutes = Math.round(Object.keys(ctx.assign).reduce((a, id) => a + (ctx.segs[id].end - ctx.segs[id].start), 0) / 60000);
    return finish(
      { ok: !failure, rows: journal.writes.length, minutes, unmatched: journal.unmatched.length, projects: [...new Set(journal.writes.map((w) => projectName(w.root)))], ...(failure ? { reason: 'grouping' } : {}) },
      { groupedAt: now, retryAt: failure ? now + RETRY_MS : null },
    );
  } catch (err) {
    logError(dataDir, 'sync', err);
    return finish({ ok: false, reason: 'error', message: String(err.message).slice(0, 200) }, { retryAt: now + RETRY_MS });
  } finally {
    try { fs.unlinkSync(lockPath(dataDir)); } catch {}
  }
}
