import fs from 'node:fs';
import path from 'node:path';
import { readSubmitted, readFeatures, readDraft, writeJsonAtomic, readState, updateState } from './store.mjs';
import { ReviewError, buildRows, projectJoins, resolveAlias } from './review.mjs';
import { makeApi, readLink, ensureFolder, ensureMonthFile, projectKey, monthFileName } from './google/account.mjs';
import { planMonth, readModel, isEntryId, monthOf, labelText } from './google/layout.mjs';
import { monthTabRules, overviewRules } from './google/style.mjs';
import { localDate } from './time.mjs';
import { readDaysOff, readDayLabels } from './days-off.mjs';
import { refreshReviewFlag } from './review-flag.mjs';
import { purgeOldLogs } from './purge.mjs';

const JOURNAL = 'submit-journal.json';
const journalPath = (d) => path.join(d, JOURNAL);
const hours = (ms) => Math.round((ms / 3600000) * 100) / 100;

function readJournal(dataDir) {
  try { return JSON.parse(fs.readFileSync(journalPath(dataDir), 'utf8')); } catch { return null; }
}

function commit(dataDir, journal, presentIds) {
  const complete = journal.entries.every((e) => presentIds.has(e.entryId));
  const submitted = readSubmitted(dataDir);
  const features = readFeatures(dataDir);
  const at = Date.now();
  let written = 0;
  for (const e of journal.entries) {
    if (!presentIds.has(e.entryId)) continue;
    written++;
    for (const s of e.segments) submitted.segments[s.id] = { end: s.end, entry: e.entryId, at };
    if (!submitted.entries.includes(e.entryId)) submitted.entries.push(e.entryId);
    const f = journal.features[e.featureId];
    const prev = features[e.featureId];
    features[e.featureId] = { ...f, lastDate: [prev?.lastDate, e.date].filter(Boolean).sort().pop() };
  }
  if (complete) for (const s of journal.handled) submitted.segments[s.id] ||= { end: s.end, entry: null, at };
  writeJsonAtomic(path.join(dataDir, 'submitted.json'), submitted);
  writeJsonAtomic(path.join(dataDir, 'features.json'), { features });
  fs.unlinkSync(journalPath(dataDir));
  return written;
}

async function reconcile(dataDir, api, journal) {
  const present = new Set();
  for (const [fileId, list] of groupBy(journal.entries, (e) => e.fileId)) {
    const sheet = await api.spreadsheet(fileId);
    for (const sheetId of new Set(list.map((e) => e.sheetId))) {
      const tab = sheet.tabs.find((t) => t.sheetId === sheetId);
      if (!tab) continue;
      for (const r of readModel(await api.monthRows(fileId, tab.title))) if (isEntryId(r.id)) present.add(r.id);
    }
  }
  return commit(dataDir, journal, present);
}

export async function recoverEarlierSubmit(dataDir, fetchImpl = fetch) {
  const journal = readJournal(dataDir);
  if (!journal) return null;
  return reconcile(dataDir, makeApi(dataDir, fetchImpl), journal);
}

export function segmentsAwaitingConfirmation(dataDir) {
  const journal = readJournal(dataDir);
  if (!journal) return new Set();
  return new Set([...journal.entries.flatMap((e) => e.segments.map((s) => s.id)), ...journal.handled.map((s) => s.id)]);
}

const labelsFor = (labels, month) => Object.entries(labels)
  .filter(([date, l]) => monthOf(date) === month && (l.kind === 'holiday' || l.kind === 'leave'))
  .map(([date, l]) => ({ date, kind: l.kind, note: l.note || '' }));

export async function submitReview(dataDir, { fetchImpl = fetch, now = Date.now() } = {}) {
  const draft = readDraft(dataDir);
  if (!draft || !draft.classified) throw new ReviewError('No review is ready. Run /timesheet:submit to start one.');

  const unsure = buildRows(draft).filter((r) => r.personal).map((r) => r.n);
  if (unsure.length) {
    throw new ReviewError(`Not submitted: row${unsure.length === 1 ? '' : 's'} ${unsure.join(', ')} ${unsure.length === 1 ? 'is' : 'are'} held back (looks personal or unclear) and the user has not said what to do. Ask whether to publish ${unsure.length === 1 ? 'it' : 'them'} or leave ${unsure.length === 1 ? 'it' : 'them'} out, apply the answer with review_edit (keep, or drop), then submit again.`);
  }

  const api = makeApi(dataDir, fetchImpl);
  if (readJournal(dataDir)) await recoverEarlierSubmit(dataDir, fetchImpl);
  const already = readSubmitted(dataDir).segments;
  for (const id of Object.keys(draft.segments)) if (already[id]) delete draft.segments[id];

  const state = readState(dataDir);
  draft.knownProjects = state.renames;
  const rows = buildRows(draft);
  const { join } = projectJoins(draft);
  const joinedInto = (project) => [...new Set([...Object.keys(join), ...Object.keys(state.aliases || {})])]
    .filter((id) => id !== project && (join[id] === project || resolveAlias(state.aliases || {}, id) === project));
  const folder = await ensureFolder(dataDir, api);
  const labels = readDayLabels(dataDir);

  // One file per month; inside it a tab per project.
  const monthFiles = new Map();
  const targets = new Map();
  for (const r of rows) {
    const month = monthOf(r.date);
    const key = `${r.project}|${month}`;
    if (targets.has(key)) continue;
    if (!monthFiles.has(month)) monthFiles.set(month, await ensureMonthFile(dataDir, api, folder, month));
    const sheet = monthFiles.get(month);
    const pkey = projectKey(r.project);
    let tab = sheet.tabs.find((t) => t.project === pkey);
    const prev = state.renames[r.project];
    const others = joinedInto(r.project).map(projectKey);
    const extra = sheet.tabs.filter((t) => others.includes(t.project));
    if (!tab && extra.length) tab = await api.addProjectTab(sheet, month, pkey, `${r.projectName} (joined)`);
    let joined = false;
    for (const t of extra) joined = (await api.joinTab(sheet, t, tab)) || joined;
    if (tab && ((prev && prev !== r.projectName) || joined || extra.length)) await api.renameTab(sheet, tab, r.projectName);
    if (!tab) tab = await api.addProjectTab(sheet, month, pkey, r.projectName);
    targets.set(key, { sheet, tab, month, values: await api.monthRows(sheet.id, tab.title) });
  }

  const submitted = readSubmitted(dataDir);
  const entries = rows.map((r) => {
    const key = `${r.project}|${monthOf(r.date)}`;
    const t = targets.get(key);
    const base = `${r.featureId}-${r.date}-`;
    const inSheet = readModel(t.values).map((x) => x.id);
    const seqs = [...submitted.entries, ...inSheet]
      .filter((id) => id.startsWith(base))
      .map((id) => Number(id.slice(base.length)))
      .filter(Number.isFinite);
    return {
      entryId: `${base}${seqs.length ? Math.max(...seqs) + 1 : 1}`,
      featureId: r.featureId,
      date: r.date,
      key,
      fileId: t.sheet.id,
      sheetId: t.tab.sheetId,
      title: r.title || '',
      description: r.description || '',
      realHours: hours(r.realMs),
      loggedHours: Math.round((r.logMinutes / 60) * 100) / 100,
      grow: inSheet.some((id) => id.startsWith(base)),
      fixedLog: draft.overrides[r.key] !== undefined,
      segments: r.segments.map((s) => ({ id: s.id, end: s.end })),
    };
  });

  const inRows = new Set(entries.flatMap((e) => e.segments.map((s) => s.id)));
  const handled = [
    ...draft.handled.map((id) => ({ id, end: now })),
    ...Object.values(draft.segments).filter((s) => !inRows.has(s.id)).map((s) => ({ id: s.id, end: s.end })),
  ];
  const features = {};
  for (const r of rows) features[r.featureId] = { id: r.featureId, project: r.project, title: r.title, description: r.description };
  updateState(dataDir, (st) => {
    st.aliases ||= {};
    for (const r of rows) {
      st.renames[r.project] = r.projectName;
      for (const s of r.segments) if (s.project !== r.project) { st.aliases[s.project] = r.project; delete st.renames[s.project]; }
    }
  });
  writeJsonAtomic(journalPath(dataDir), { createdAt: now, entries, handled, features });

  let failure = null;
  for (const [key, list] of groupBy(entries, (e) => e.key)) {
    const t = targets.get(key);
    try {
      await api.applyMonthOps(t.sheet.id, t.tab.sheetId, planMonth(t.values, list, labelsFor(labels, t.month)));
    } catch (err) {
      failure = err;
      break;
    }
  }

  let written;
  try {
    written = await reconcile(dataDir, api, readJournal(dataDir));
  } catch (err) {
    throw Object.assign(err, { pendingConfirmation: true });
  }

  if (failure) {
    const done = readSubmitted(dataDir).segments;
    for (const id of Object.keys(draft.segments)) if (done[id]) delete draft.segments[id];
    writeJsonAtomic(path.join(dataDir, 'review.json'), draft);
  } else {
    try { fs.unlinkSync(path.join(dataDir, 'review.json')); } catch {}
  }

  const settled = readSubmitted(dataDir).segments;
  updateState(dataDir, (st) => { for (const id of Object.keys(st.parked)) if (settled[id]) delete st.parked[id]; });
  try { refreshReviewFlag(dataDir, Date.now(), { force: true }); } catch {}
  if (!failure) try { purgeOldLogs(dataDir, Date.now(), { force: true }); } catch {}
  const months = new Set([...entries.map((e) => monthOf(e.date)), ...(state.labelsPending || []).map(monthOf)]);
  try {
    await finishSheets(dataDir, api, folder, months);
  } catch {}

  const done = new Set(readSubmitted(dataDir).entries);
  return {
    rows: rows.filter((r, i) => done.has(entries[i].entryId)).map((r) => ({ date: r.date, project: r.projectName, title: r.title, minutes: r.logMinutes })),
    written,
    total: entries.length,
    hours: entries.filter((e) => done.has(e.entryId)).reduce((a, e) => a + e.loggedHours, 0),
    url: folder.url,
    files: [...monthFiles.entries()].sort().reverse().map(([month, s]) => ({ month, name: monthFileName(month, folder.user), url: s.url })),
    failure,
    date: localDate(now),
  };
}

// Holiday and leave rows, colours for days off, and each month's Summary. Safe to repeat.
export async function finishSheets(dataDir, api, folder, months) {
  const state = readState(dataDir);
  const daysOff = readDaysOff(dataDir);
  const labels = readDayLabels(dataDir);
  const all = new Set([...months, ...(state.rulesDirty ? Object.keys(readLink(dataDir)?.months || {}) : [])]);
  for (const month of all) {
    const sheet = await ensureMonthFile(dataDir, api, folder, month, { create: false });
    if (!sheet) continue;
    const rules = new Map();
    const projectTabs = sheet.tabs.filter((t) => t.project);
    for (const tab of projectTabs) {
      if (months.has(month)) {
        const ops = planMonth(await api.monthRows(sheet.id, tab.title), [], labelsFor(labels, month));
        if (ops.length) await api.applyMonthOps(sheet.id, tab.sheetId, ops);
      }
    }
    const notes = Object.fromEntries(labelsFor(labels, month).map((l) => [l.date, labelText(l)]));
    const cols = await api.writeSummary(sheet, month, notes);
    for (const tab of projectTabs) rules.set(tab.sheetId, monthTabRules(tab.sheetId, daysOff, { title: sheet.summary.title, columnCount: cols }));
    rules.set(sheet.summary.sheetId, overviewRules(sheet.summary.sheetId, daysOff, cols));
    await api.syncRules(sheet.id, rules);
  }
  updateState(dataDir, (s) => { s.labelsPending = []; s.rulesDirty = false; });
}

function groupBy(list, key) {
  const m = new Map();
  for (const x of list) {
    const k = key(x);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
}

