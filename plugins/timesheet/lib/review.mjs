import crypto from 'node:crypto';
import { readState, readSubmitted, readFeatures, readDraft, writeDraft } from './store.mjs';
import { listEventDates, readEvents } from './events.mjs';
import { deriveSegments } from './blocks.mjs';
import { redact, cleanTitle, cleanDescription } from './redact.mjs';
import { readDaysOff, isDayOff, readDayLabels } from './days-off.mjs';
import { localDate, shiftDate, formatDate, fmtDuration, localTime, unionMs } from './time.mjs';

const PROMPT_CHARS = 300;
const REPLY_CHARS = 240;
const FILES_MAX = 6;
const PARALLEL_SLACK_MS = 15 * 60000;
const RECENT_DAYS = 14;
const HISTORY_MAX = 50;
const SMALL_MS = 30 * 60000;
const PAGE_CHARS = 40000;

const newFeatureId = () => 'f_' + crypto.randomBytes(6).toString('hex');
const isOwnCommand = (prompt) => /^\s*\/timesheet:/.test(prompt || '');
const rowKey = (fid, date) => `${fid}|${date}`;

export class ReviewError extends Error {}

// Projects that are one project: a folder and its later git remote (recorded by the hook),
// plus projects the user joined by giving them the same name.
export function projectAliases(state, events) {
  const map = { ...(state.aliases || {}) };
  for (const ev of events) if (ev.e === 'prompt' && ev.r && ev.r !== ev.p && !map[ev.r]) map[ev.r] = ev.p;
  return map;
}

export function resolveAlias(map, id) {
  const seen = new Set();
  while (map[id] && !seen.has(id)) { seen.add(id); id = map[id]; }
  return id;
}

const pathLike = (id) => /^(\/|[a-z]:[\\/]|\\\\)/i.test(id);

// Projects with the same name share one tab. The one kept is a project already in the sheet,
// then a git remote over a folder path.
export function projectJoins(draft) {
  const known = { ...(draft.knownProjects || {}), ...draft.projects };
  const rank = (id) => `${draft.knownProjects?.[id] ? 0 : 1}${id.startsWith('name:') ? 2 : pathLike(id) ? 1 : 0}${id}`;
  const ids = Object.keys(known).sort((a, b) => rank(a).localeCompare(rank(b)));
  const first = new Map();
  const join = {};
  for (const id of ids) {
    const key = String(known[id]).trim().toLowerCase();
    if (!first.has(key)) first.set(key, id);
    join[id] = first.get(key);
  }
  return { join, names: known };
}

// Work already submitted up to some moment is cut there: what came after is pending again.
function unsubmittedPart(s, submitted) {
  let id = s.id;
  let start = s.start;
  for (let rec = submitted[id]; rec; rec = submitted[id]) {
    if (!(rec.end < s.end)) return null;
    start = Math.max(start, rec.end);
    id = `${s.id}~${rec.end}`;
  }
  return id === s.id ? s : { ...s, id, start };
}

export function pendingSegments(dataDir, now = Date.now(), exclude = new Set(), { includeIgnored = false, includeLive = false } = {}) {
  const state = readState(dataDir);
  const ignored = includeIgnored ? new Set() : new Set(state.ignored);
  const submitted = readSubmitted(dataDir).segments;
  const events = readEvents(dataDir, listEventDates(dataDir));
  const aliases = projectAliases(state, events);
  return deriveSegments(events, { idleMs: state.settings.idleMinutes * 60000, now })
    .filter((s) => (includeLive || !s.live) && s.end > s.start)
    .map((s) => unsubmittedPart(s, submitted))
    .filter((s) => s && s.end > s.start && !exclude.has(s.id))
    .map((s) => ({ ...s, project: resolveAlias(aliases, s.project) }))
    .filter((s) => !ignored.has(s.project))
    .map((s) => ({ ...s, name: state.renames[s.project] || suggestProjectName(s.name || s.project), named: Boolean(state.renames[s.project]) }));
}

const ACRONYMS = new Set(['api', 'ui', 'ux', 'cli', 'sdk', 'ios', 'fe', 'be', 'ai', 'ml', 'mcp', 'crm', 'cms', 'erp', 'qa', 'db', 'css', 'html', 'js', 'ts', 'aws', 'gcp', 'seo', 'pdf', 'v2', 'v3']);

export function suggestProjectName(raw) {
  const words = String(raw || '').split('/').pop()
    .replace(/\.git$/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_.\-]+/)
    .filter(Boolean);
  if (!words.length) return String(raw || 'Project');
  return words.map((w) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ').slice(0, 60);
}

export function startReview(dataDir, now = Date.now(), exclude = new Set(), { fresh = false, from = null, to = null, narrow = false } = {}) {
  const state = readState(dataDir);
  const prev = fresh ? null : readDraft(dataDir);
  const keep = prev && prev.version === 1 && prev.classified ? prev : null;
  // A row moved to another day in an unfinished review counts on the day it was moved to.
  const inScope = (s) => {
    const date = keep?.segments[s.id]?.date || s.date;
    return (!from || date >= from) && (!to || date <= to);
  };
  const all = pendingSegments(dataDir, now, exclude, { includeLive: true });
  const segs = all.filter(inScope);
  const outside = all.filter((s) => !inScope(s) && !isOwnCommand(s.prompt));
  // Reviewing fewer days than an unfinished review holds would throw away the changes made on the
  // other days. Nothing is touched until the user has chosen.
  if (keep && !narrow && keep.history?.length) {
    const lost = Object.values(keep.segments).filter((s) => !inScope(s));
    if (lost.length) return { blocked: true, days: [...new Set(lost.map((s) => s.date))].sort() };
  }

  const draft = {
    version: 1,
    createdAt: keep?.createdAt || now,
    segments: {},
    handled: [],
    projects: {},
    features: keep?.features || {},
    assign: {},
    overrides: keep?.overrides || {},
    dropped: keep?.dropped || [],
    classified: Boolean(keep),
    history: keep?.history || [],
    newProjects: [],
    parallelOk: keep?.parallelOk || [],
  };
  for (const s of segs) {
    if (isOwnCommand(s.prompt)) { draft.handled.push(s.id); continue; }
    draft.projects[s.project] = s.name;
    if (!s.named && !draft.newProjects.includes(s.project)) draft.newProjects.push(s.project);
    const old = keep?.segments[s.id];
    draft.segments[s.id] = {
      id: s.id,
      session: s.session,
      project: old?.project || s.project,
      date: old?.date || s.date,
      ...(old?.movedFrom ? { movedFrom: old.movedFrom } : {}),
      start: s.start,
      end: s.end,
      prompt: promptText(s),
      ...(s.reply ? { reply: redact(s.reply).replace(/\s+/g, ' ').trim().slice(0, REPLY_CHARS) } : {}),
      ...(s.files?.length ? { files: s.files.slice(0, FILES_MAX) } : {}),
      blockId: s.blockId,
    };
    if (keep?.assign[s.id]) draft.assign[s.id] = keep.assign[s.id];
  }
  if (keep) {
    const done = readSubmitted(dataDir).segments;
    for (const s of Object.values(keep.segments)) {
      if (!s.manual || done[s.id] || !inScope(s)) continue;
      draft.segments[s.id] = s;
      draft.assign[s.id] = keep.assign[s.id];
    }
    for (const s of Object.values(draft.segments)) {
      const name = keep.projects[s.project];
      if (name) draft.projects[s.project] = name;
    }
    for (const [id, name] of Object.entries(keep.projects)) if (id.startsWith('name:')) draft.projects[id] = name;
    draft.newProjects = [...new Set([...draft.newProjects, ...(keep.newProjects || [])])].filter((id) => draft.projects[id] && !state.renames[id]);
  }
  draft.pages = makePages(draft, state.renames);
  writeDraft(dataDir, draft);
  const list = Object.values(draft.segments);
  return {
    segments: list.length,
    projects: Object.keys(draft.projects).length,
    days: new Set(list.map((s) => s.date)).size,
    resumed: Boolean(keep),
    toGroup: draft.pages.flat().length,
    outside: { segments: outside.length, days: new Set(outside.map((s) => s.date)).size },
  };
}

function promptText(s) {
  const text = redact(s.prompt).replace(/\s+/g, ' ').trim().slice(0, PROMPT_CHARS);
  const shown = text || (s.auto ? '(no prompt typed: Claude carried on after a background task)' : '');
  return s.cont ? `(continued after a long wait) ${shown}` : shown;
}

// The classifier reads the work in pages small enough for one tool result. Projects already
// in the sheet come first, so new projects can point at their features.
function makePages(draft, known) {
  const { join } = projectJoins({ ...draft, knownProjects: known });
  const rank = (s) => `${known[join[s.project]] ? 0 : 1}${join[s.project]}`;
  const open = Object.values(draft.segments)
    .filter((s) => !draft.assign[s.id])
    .sort((a, b) => rank(a).localeCompare(rank(b)) || a.start - b.start);
  const pages = [];
  let size = PAGE_CHARS;
  for (const s of open) {
    const cost = s.prompt.length + (s.reply?.length || 0) + (s.files || []).join(' ').length + 140;
    if (size + cost > PAGE_CHARS) { pages.push([]); size = 0; }
    pages[pages.length - 1].push(s.id);
    size += cost;
  }
  return pages;
}

function requireDraft(dataDir, now = Date.now()) {
  const draft = requireDraftRaw(dataDir);
  draft.daysOff = readDaysOff(dataDir);
  draft.knownProjects = readState(dataDir).renames;
  draft.gaps = quietDays(dataDir, draft, now);
  return draft;
}

// Working days (not days off) with no tracked work at all and no answer yet, from the first
// day in this review up to yesterday (at most 31 days back).
function quietDays(dataDir, draft, now) {
  const dates = Object.values(draft.segments).map((s) => s.date).sort();
  if (!dates.length) return [];
  const yesterday = shiftDate(localDate(now), -1);
  let d = [dates[0], shiftDate(localDate(now), -31)].sort().pop();
  const worked = new Set([...listEventDates(dataDir), ...dates]);
  const labels = readDayLabels(dataDir);
  const off = draft.daysOff || [6, 0];
  const out = [];
  for (; d <= yesterday; d = shiftDate(d, 1)) {
    if (!worked.has(d) && !labels[d] && !isDayOff(d, off)) out.push(d);
  }
  return out;
}

function requireDraftRaw(dataDir) {
  const draft = readDraft(dataDir);
  if (!draft || draft.version !== 1) throw new ReviewError('No review in progress. Run /timesheet:submit to start one.');
  return draft;
}

function recentFeatures(dataDir, today) {
  const cutoff = shiftDate(today, -RECENT_DAYS);
  return Object.values(readFeatures(dataDir)).filter((f) => (f.lastDate || '') >= cutoff);
}

export function classifierInput(dataDir, now = Date.now(), { page = 1 } = {}) {
  const draft = requireDraft(dataDir);
  const today = localDate(now);
  const recent = recentFeatures(dataDir, today);
  const sessionLabels = new Map();
  const { join, names } = projectJoins(draft);
  const pages = draft.pages?.length ? draft.pages : [Object.keys(draft.segments)];
  const n = Math.min(Math.max(1, Math.round(Number(page) || 1)), pages.length);
  const ids = new Set(pages[n - 1].filter((id) => draft.segments[id] && !draft.assign[id]));
  const used = new Set(Object.values(draft.assign));
  const featuresOf = (id) => [
    ...recent.filter((f) => (join[f.project] || f.project) === id),
    ...Object.values(draft.features).filter((f) => join[f.project] === id && !recent.some((r) => r.id === f.id) && used.has(f.id)),
  ].map((f) => ({ id: f.id, title: f.title, description: f.description }));
  const canon = [...new Set(Object.keys(draft.projects).map((id) => join[id]))];
  const projects = canon.map((id) => {
    const segments = Object.values(draft.segments)
      .filter((s) => ids.has(s.id) && join[s.project] === id)
      .sort((a, b) => a.start - b.start)
      .map((s) => {
        if (!sessionLabels.has(s.session)) sessionLabels.set(s.session, `S${sessionLabels.size + 1}`);
        return {
          id: s.id,
          session: sessionLabels.get(s.session),
          date: s.date,
          start: localTime(s.start),
          minutes: Math.max(1, Math.round((s.end - s.start) / 60000)),
          prompt: s.prompt,
          ...(s.reply ? { reply: s.reply } : {}),
          ...(s.files ? { files: s.files } : {}),
        };
      });
    return {
      project: id,
      name: names[id],
      new: !draft.knownProjects?.[id],
      recentFeatures: featuresOf(id),
      segments,
    };
  }).filter((p) => p.segments.length);
  const all = [...new Set([...Object.keys(draft.knownProjects || {}), ...canon].map((id) => join[id] || id))];
  const otherProjects = all
    .filter((id) => !projects.some((p) => p.project === id))
    .map((id) => ({ project: id, name: names[id], features: featuresOf(id).map(({ id: fid, title }) => ({ id: fid, title })) }));
  return { page: n, pages: pages.length, projects, otherProjects };
}

function fallbackLabel(prompt) {
  const t = cleanTitle(prompt || '');
  return t || 'Untitled work';
}

function assignFallback(draft, segIds) {
  const { join } = projectJoins(draft);
  const groups = new Map();
  for (const id of segIds) {
    const s = draft.segments[id];
    const key = `${join[s.project]}|${s.session}|${s.date}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  for (const segs of groups.values()) {
    segs.sort((a, b) => a.start - b.start);
    const fid = newFeatureId();
    draft.features[fid] = {
      id: fid,
      project: join[segs[0].project],
      title: fallbackLabel(segs[0].prompt),
      description: '',
      confidence: 'low',
      existing: false,
    };
    for (const s of segs) draft.assign[s.id] = fid;
  }
}

export function saveClassification(dataDir, result, now = Date.now()) {
  const draft = requireDraft(dataDir);
  const recent = new Map(recentFeatures(dataDir, localDate(now)).map((f) => [f.id, f]));
  const { join } = projectJoins(draft);
  const projectIds = new Set([...Object.keys(draft.knownProjects || {}), ...Object.keys(draft.projects)]);
  const keys = new Map();
  const assigned = new Set(Object.values(draft.assign));
  const saved = [];
  let accepted = 0;

  for (const p of Array.isArray(result?.projects) ? result.projects : []) {
    for (const f of Array.isArray(p?.features) ? p.features : []) {
      const segIds = (Array.isArray(f?.segments) ? f.segments : [])
        .filter((id) => draft.segments[id] && !draft.assign[id]);
      if (!segIds.length) continue;
      const project = join[draft.segments[segIds[0]].project];
      const own = segIds.filter((id) => join[draft.segments[id].project] === project);
      const prior = recent.get(f.feature) || draft.features[f.feature];
      const reuse = prior && (join[prior.project] || prior.project) === project ? prior : null;
      const title = cleanTitle(f.title);
      const same = (x) => (join[x.project] || x.project) === project && title && String(x.title).trim().toLowerCase() === title.toLowerCase();
      const twin = reuse ? null : Object.values(draft.features).find((x) => same(x) && assigned.has(x.id)) || [...recent.values()].find(same);
      const fid = reuse ? reuse.id : twin ? twin.id : newFeatureId();
      if (!draft.features[fid]) {
        draft.features[fid] = {
          id: fid,
          project,
          title: title || reuse?.title || fallbackLabel(draft.segments[own[0]].prompt),
          description: cleanDescription(f.description) || reuse?.description || twin?.description || '',
          confidence: f.confidence === 'high' ? 'high' : 'low',
          existing: recent.has(fid),
        };
      }
      if (f.personal === true) draft.features[fid].personal = true;
      if (f.key !== undefined && f.key !== null) keys.set(String(f.key), fid);
      saved.push([fid, f, project]);
      for (const id of own) { draft.assign[id] = fid; accepted++; }
      assigned.add(fid);
    }
  }

  for (const [fid, f, project] of saved) {
    const target = projectIds.has(f.belongsTo) ? join[f.belongsTo] || f.belongsTo : null;
    if (!target || target === project) continue;
    const ref = keys.get(String(f.partOf)) || f.partOf;
    const inDraft = draft.features[ref] && join[draft.features[ref].project] === target ? draft.features[ref] : null;
    const old = !inDraft && recent.get(ref) && (join[recent.get(ref).project] || recent.get(ref).project) === target ? recent.get(ref) : null;
    draft.features[fid].suggest = {
      project: target,
      ...(inDraft || old ? { partOf: ref, sameWork: f.sameWork === true } : {}),
      ...(old ? { recent: { title: old.title, description: old.description || '' } } : {}),
    };
  }

  draft.classified = true;
  draft.history = [];
  writeDraft(dataDir, draft);
  const remaining = Object.keys(draft.segments).filter((id) => !draft.assign[id]).length;
  return { accepted, remaining };
}

export function buildRows(draft) {
  const { join, names } = projectJoins(draft);
  const groups = new Map();
  for (const s of Object.values(draft.segments)) {
    const fid = draft.assign[s.id];
    if (!fid) continue;
    const key = rowKey(fid, s.date);
    if (draft.dropped.includes(key)) continue;
    if (!groups.has(key)) groups.set(key, { key, fid, date: s.date, segs: [] });
    groups.get(key).segs.push(s);
  }
  const rows = [...groups.values()].map((g) => {
    const f = draft.features[g.fid];
    g.segs.sort((a, b) => a.start - b.start);
    const realMs = unionMs(g.segs.map((s) => [s.start, s.end]));
    const suggested = Math.max(15, Math.round(realMs / 60000 / 15) * 15);
    return {
      key: g.key,
      featureId: g.fid,
      date: g.date,
      project: join[f.project] || f.project,
      projectName: names[join[f.project] || f.project] || f.project,
      title: f.title,
      description: f.description,
      lowConfidence: f.confidence !== 'high',
      personal: Boolean(f.personal),
      realMs,
      logMinutes: draft.overrides[g.key] ?? suggested,
      first: g.segs[0].start,
      segments: g.segs,
      dayOff: isDayOff(g.date, draft.daysOff),
    };
  });
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.projectName.localeCompare(b.projectName) || a.first - b.first);
  rows.forEach((r, i) => { r.n = i + 1; });
  return rows;
}

const fmtMinutes = (m) => fmtDuration(m * 60000);
const cell = (t) => String(t || '').replace(/\|/g, '/').replace(/\n/g, ' ');

// Work the classifier thinks belongs to another project, per project it was found in.
// "whole" means a new project whose work all points at one existing project: joining it is permanent.
function suggestions(draft, rows) {
  const { join } = projectJoins(draft);
  const groups = new Map();
  for (const r of rows) {
    const sug = draft.features[r.featureId].suggest;
    if (!sug || join[sug.project] === r.project) continue;
    if (!groups.has(r.project)) groups.set(r.project, []);
    groups.get(r.project).push({ row: r, sug });
  }
  return [...groups.entries()].map(([source, list]) => {
    const all = rows.filter((r) => r.project === source);
    const targets = new Set(list.map((x) => join[x.sug.project]));
    const isNew = !draft.knownProjects?.[source] && (draft.newProjects || []).some((id) => join[id] === source);
    return { source, list, whole: isNew && targets.size === 1 && list.length === all.length };
  });
}

const folds = (sug, realMs) => Boolean(sug.partOf) && (realMs < SMALL_MS || sug.sameWork);
const partTitle = (draft, sug) => draft.features[sug.partOf]?.title || sug.recent?.title || '';

function renderSuggestions(draft, groups) {
  const { names, join } = projectJoins(draft);
  const out = ['**Looks like part of another project**', ''];
  for (const g of groups) {
    const into = g.list.filter((x) => folds(x.sug, x.row.realMs))
      .map((x) => `row ${x.row.n} (${fmtDuration(x.row.realMs)}) would go into “${cell(partTitle(draft, x.sug))}”`);
    const tail = into.length ? ` ${into.join('; ')}.` : '';
    const nums = (list) => `row${list.length === 1 ? '' : 's'} ${list.map((x) => x.row.n).join(', ')}`;
    if (g.whole) {
      out.push(`- ${cell(names[g.source])} (${nums(g.list)}) looks like part of ${cell(names[join[g.list[0].sug.project]])}.${tail}`);
      continue;
    }
    const byTarget = new Map();
    for (const x of g.list) {
      const t = join[x.sug.project];
      if (!byTarget.has(t)) byTarget.set(t, []);
      byTarget.get(t).push(x);
    }
    const parts = [...byTarget.entries()].map(([t, list]) => `${nums(list)} look${list.length === 1 ? 's' : ''} like ${cell(names[t])} work`);
    out.push(`- In ${cell(names[g.source])}: ${parts.join('; ')}.${tail}`);
  }
  out.push('', 'Join them? Say yes, or say which to keep apart.', '');
  return out;
}

export function renderTable(draft) {
  const rows = buildRows(draft);
  if (!rows.length) return 'Nothing left to submit: every row has been dropped. Say "undo" to bring rows back, or cancel.';
  const out = [];
  const { join, names } = projectJoins(draft);
  const groups = suggestions(draft, rows);
  const raw = [...new Set(rows.flatMap((r) => r.segments.map((x) => x.project)))];
  const fresh = raw.filter((id) => (draft.newProjects || []).includes(id) && draft.projects[id]);
  if (fresh.length) {
    out.push(`**New project${fresh.length === 1 ? '' : 's'}: confirm the name${fresh.length === 1 ? '' : 's'}**`, '', '| Name in your sheet | Found in |', '|---|---|');
    for (const id of fresh) {
      const joinsKnown = join[id] !== id && draft.knownProjects?.[join[id]];
      const whole = groups.find((g) => g.whole && g.source === join[id]);
      const hint = whole ? ` (looks like part of ${names[join[whole.list[0].sug.project]]}, see below)` : '';
      out.push(`| ${cell(draft.projects[id])}${joinsKnown ? ' (existing tab)' : ''}${cell(hint)} | ${cell(id.startsWith('name:') ? 'added in this review' : id)} |`);
    }
    out.push('', 'Each name becomes a tab in your Google Sheet. Keep it, or tell me a better one.');
    if (raw.some((id) => join[id] !== id && (fresh.includes(id) || fresh.includes(join[id])))) {
      out.push('Places with the same name are one project and share one tab. Rename one to keep them apart.');
    }
    out.push('');
  }
  if (groups.length) out.push(...renderSuggestions(draft, groups));
  const dates = [...new Set(rows.map((r) => r.date))];
  let allReal = 0;
  let allLog = 0;
  const parallel = [];
  for (const date of dates) {
    const dayRows = rows.filter((r) => r.date === date);
    out.push(`**${formatDate(date)}**${dayRows[0].dayOff ? ' · day off' : ''}`, '', '| # | Project | Feature | Description | Real | Log |', '|---|---|---|---|---|---|');
    for (const r of dayRows) {
      out.push(`| ${r.n}${r.lowConfidence ? ' ⚠' : ''} | ${cell(r.projectName)} | ${cell(r.title)}${r.personal ? ' (personal?)' : ''} | ${cell(r.description)} | ${fmtDuration(r.realMs)} | ${fmtMinutes(r.logMinutes)} |`);
    }
    const real = dayRows.reduce((a, r) => a + r.realMs, 0);
    const log = dayRows.reduce((a, r) => a + r.logMinutes, 0);
    allReal += real;
    allLog += log;
    const wall = unionMs(dayRows.flatMap((r) => r.segments.map((s) => [s.start, s.end])));
    out.push('', `Day total: real ${fmtDuration(real)} · log ${fmtMinutes(log)}`);
    if (real > wall + 60000) out.push(`Note: real time is more than the ${fmtDuration(wall)} you actually worked this day, because sessions ran in parallel.`);
    const clock = Math.max(15, Math.round(wall / 60000 / 15) * 15);
    if (real > wall + 60000 && log * 60000 > wall + PARALLEL_SLACK_MS && log > clock && !(draft.parallelOk || []).includes(date)) parallel.push({ date, log, clock });
    out.push('');
  }
  if (dates.length > 1) out.push(`**All days: real ${fmtDuration(allReal)} · log ${fmtMinutes(allLog)}**`, '');
  if (rows.some((r) => r.lowConfidence)) out.push('⚠ = unsure grouping, worth a check.');
  const personal = rows.filter((r) => r.personal).map((r) => r.n);
  if (personal.length) {
    out.push('', `**Looks personal, not work:** row${personal.length === 1 ? '' : 's'} ${personal.join(', ')}. Drop ${personal.length === 1 ? 'it' : 'them'}, or keep ${personal.length === 1 ? 'it' : 'them'}?`);
  }
  for (const p of parallel) {
    out.push('', `**Parallel sessions on ${formatDate(p.date)}:** ${fmtMinutes(p.log)} would be logged, but the day's work spans ${fmtMinutes(p.clock)} by the clock. Keep ${fmtMinutes(p.log)}, or log ${fmtMinutes(p.clock)} for the day?`);
  }
  if (draft.gaps?.length) {
    out.push('', `**No work recorded on:** ${draft.gaps.map(formatDate).join('; ')}. Holiday, leave, or just ${draft.gaps.length === 1 ? 'a day' : 'days'} without Claude work?`);
  }
  if (!draft.daysOff) {
    out.push('', '**Your days off are not set.** Which days of the week do you usually not work (for example Saturday and Sunday)? They get their own colour in your sheet.');
  } else {
    const off = rows.filter((r) => r.dayOff);
    if (off.length) {
      const list = off.map((r) => r.n);
      out.push('', `**Work on a day off:** row${list.length === 1 ? '' : 's'} ${list.join(', ')}. Keep ${list.length === 1 ? 'it' : 'them'} on ${list.length === 1 ? 'that day' : 'those days'}, or move ${list.length === 1 ? 'it' : 'them'} to another day?`);
    }
  }
  return out.join('\n').trim();
}

export function tableFor(dataDir) {
  const draft = requireDraft(dataDir);
  const missing = Object.keys(draft.segments).filter((id) => !draft.assign[id]);
  if (missing.length || !draft.classified) {
    assignFallback(draft, missing);
    draft.classified = true;
    writeDraft(dataDir, draft);
  }
  return renderTable(draft);
}

export function rowDetails(dataDir, n) {
  const draft = requireDraft(dataDir);
  const row = buildRows(draft).find((r) => r.n === n);
  if (!row) throw new ReviewError(`There is no row ${n}.`);
  const lines = [`Row ${n}: ${row.title} (${row.projectName}, ${formatDate(row.date)})`, ''];
  row.segments.forEach((s, i) => {
    lines.push(`${i + 1}. ${localTime(s.start)}–${localTime(s.end)} (${fmtDuration(s.end - s.start)}): ${s.prompt || '(no prompt text)'}`);
  });
  return lines.join('\n');
}

function snapshot(draft) {
  return JSON.parse(JSON.stringify({
    features: draft.features, assign: draft.assign, overrides: draft.overrides,
    dropped: draft.dropped, projects: draft.projects, newProjects: draft.newProjects || [],
    parallelOk: draft.parallelOk || [],
    segProjects: Object.fromEntries(Object.values(draft.segments).map((s) => [s.id, s.project])),
    segDates: Object.fromEntries(Object.values(draft.segments).map((s) => [s.id, s.date])),
  }));
}

function restore(draft, snap) {
  Object.assign(draft, {
    features: snap.features, assign: snap.assign, overrides: snap.overrides,
    dropped: snap.dropped, projects: snap.projects, newProjects: snap.newProjects || [],
    parallelOk: snap.parallelOk || [],
  });
  for (const [id, project] of Object.entries(snap.segProjects)) if (draft.segments[id]) draft.segments[id].project = project;
  for (const [id, date] of Object.entries(snap.segDates || {})) if (draft.segments[id]) draft.segments[id].date = date;
}

function findProject(draft, name, allowNew) {
  const want = String(name || '').trim();
  if (!want) throw new ReviewError('Say which project.');
  const known = { ...(draft.knownProjects || {}), ...draft.projects };
  const hit = Object.entries(known).find(([id, n]) => id === want || String(n).toLowerCase() === want.toLowerCase());
  if (hit) {
    draft.projects[hit[0]] ||= hit[1];
    return hit[0];
  }
  if (!allowNew) {
    throw new ReviewError(`"${want}" isn't a project yet. Ask the user whether to create a new project called "${want}", then repeat this edit with new_project: true. Existing projects: ${Object.values(known).join(', ') || 'none'}.`);
  }
  const id = `name:${want}`;
  draft.projects[id] = want;
  draft.newProjects = [...new Set([...(draft.newProjects || []), id])];
  return id;
}

// After project names change, a feature whose work now belongs to different projects is split per project.
function realignFeatures(draft) {
  const { join } = projectJoins(draft);
  const moved = new Map();
  for (const seg of Object.values(draft.segments)) {
    const fid = draft.assign[seg.id];
    const f = fid && draft.features[fid];
    if (!f) continue;
    const project = join[seg.project] || seg.project;
    if (join[f.project] === project) { f.project = project; continue; }
    const key = `${fid}|${project}`;
    if (!moved.has(key)) moved.set(key, cloneFeature(draft, f, { project }));
    draft.assign[seg.id] = moved.get(key);
  }
}

function cloneFeature(draft, from, overrides = {}) {
  const fid = newFeatureId();
  draft.features[fid] = { ...from, id: fid, existing: false, ...overrides };
  return fid;
}

function checkDate(value) {
  const date = String(value || '').trim();
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(date) && localDate(new Date(`${date}T12:00:00`).getTime()) === date;
  if (!ok) throw new ReviewError('Give the day as a date, like 2026-12-04.');
  if (date > localDate(Date.now())) throw new ReviewError("Work can't be put on a day in the future.");
  return date;
}

function cleanProjectName(t) {
  return String(t || '').replace(/[[\]*?:/\\`<>{}|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

// Moves a row's work into the related feature of its new project when it is small or the same work.
function fold(draft, segIds, date, fromKey, sug, realMs) {
  if (!folds(sug, realMs)) return null;
  const { join } = projectJoins(draft);
  let target = draft.features[sug.partOf];
  if (!target && sug.recent) {
    target = draft.features[sug.partOf] = {
      id: sug.partOf, project: sug.project, title: sug.recent.title, description: sug.recent.description, confidence: 'high', existing: true,
    };
  }
  if (!target || join[target.project] !== join[sug.project]) return null;
  const toKey = rowKey(target.id, date);
  if (draft.overrides[fromKey] !== undefined) {
    const base = draft.overrides[toKey] ?? (buildRows(draft).find((r) => r.key === toKey)?.logMinutes || 0);
    draft.overrides[toKey] = base + draft.overrides[fromKey];
  }
  delete draft.overrides[fromKey];
  for (const id of segIds) draft.assign[id] = target.id;
  return target.title;
}

function moveRow(draft, r, project) {
  const fid = cloneFeature(draft, draft.features[r.featureId], { project, confidence: 'high' });
  delete draft.features[fid].suggest;
  for (const s of r.segments) {
    draft.assign[s.id] = fid;
    draft.segments[s.id].project = project;
  }
  const key = rowKey(fid, r.date);
  if (draft.overrides[r.key] !== undefined) draft.overrides[key] = draft.overrides[r.key];
  delete draft.overrides[r.key];
  return { fid, key };
}

export function editReview(dataDir, input) {
  const draft = requireDraft(dataDir);
  if (!draft.classified) throw new ReviewError('Show the table first.');
  const list = Array.isArray(input?.edits) ? input.edits : [input];
  if (!list.length) throw new ReviewError('No changes given.');
  if (list.some((e) => e?.action === 'undo')) {
    if (list.length > 1) throw new ReviewError('Undo has to be on its own.');
    const snap = draft.history.pop();
    if (!snap) throw new ReviewError('Nothing to undo.');
    restore(draft, snap);
    writeDraft(dataDir, draft);
    return renderTable(draft);
  }

  // Row numbers always mean the table the user saw before these changes.
  const shown = buildRows(draft);
  const row = (n) => {
    const o = shown.find((x) => x.n === Number(n));
    if (!o) throw new ReviewError(`There is no row ${n}.`);
    const cur = buildRows(draft).find((x) => x.segments.some((s) => s.id === o.segments[0].id));
    if (!cur) throw new ReviewError(`Row ${n} was dropped by an earlier change in this list.`);
    return { ...cur, n: o.n };
  };
  const before = snapshot(draft);
  const notes = [];
  list.forEach((edit, i) => {
    try {
      applyEdit(draft, edit, row, notes);
    } catch (err) {
      if (list.length > 1 && err instanceof ReviewError) {
        throw new ReviewError(`Change ${i + 1} of ${list.length} (${edit?.action}) failed: ${err.message} Nothing was changed.`);
      }
      throw err;
    }
  });

  draft.history.push(before);
  if (draft.history.length > HISTORY_MAX) draft.history.shift();
  writeDraft(dataDir, draft);
  const table = renderTable(draft);
  return notes.length ? `${notes.join('\n')}\n\n${table}` : table;
}

function applyEdit(draft, edit, row, notes) {
  switch (edit?.action) {
    case 'set_time': {
      const r = row(edit.row);
      const m = Math.round(Number(edit.minutes));
      if (!Number.isFinite(m) || m < 0 || m > 24 * 60) throw new ReviewError('Time must be between 0 and 24 hours.');
      draft.overrides[r.key] = m;
      break;
    }
    case 'rename': {
      const r = row(edit.row);
      const title = cleanTitle(edit.title);
      if (!title) throw new ReviewError('The new title is empty.');
      draft.features[r.featureId].title = title;
      draft.features[r.featureId].confidence = 'high';
      break;
    }
    case 'describe': {
      const r = row(edit.row);
      draft.features[r.featureId].description = cleanDescription(edit.description);
      break;
    }
    case 'merge': {
      const list = (edit.rows || []).map(Number);
      if (list.length < 2) throw new ReviewError('Name at least two rows to merge; the first one is kept.');
      const target = row(list[0]);
      let otherDay = false;
      for (const n of [...new Set(list.slice(1))]) {
        const r = row(n);
        if (r.key === target.key) continue;
        if (r.project !== target.project) throw new ReviewError(`Row ${n} is in ${r.projectName}, row ${target.n} is in ${target.projectName}. Move row ${n} to ${target.projectName} first (both changes can go in one list).`);
        if (r.date !== target.date) otherDay = true;
        for (const s of r.segments) draft.assign[s.id] = target.featureId;
        if (draft.overrides[r.key] !== undefined && r.date === target.date) {
          draft.overrides[target.key] = (draft.overrides[target.key] ?? target.logMinutes) + draft.overrides[r.key];
        }
        delete draft.overrides[r.key];
      }
      draft.features[target.featureId].confidence = 'high';
      if (otherDay) notes.push(`Rows on different days stay on their own days; they now share the title “${target.title}”. To put the time on one day, use a date move.`);
      break;
    }
    case 'split': {
      const r = row(edit.row);
      const groups = Array.isArray(edit.groups) ? edit.groups : [];
      if (r.segments.length < 2) throw new ReviewError(`Row ${r.n} is one continuous piece of work and can't be split further.`);
      if (groups.length < 2) throw new ReviewError('Give at least two groups of piece numbers (see the row details).');
      const seen = new Set();
      for (const g of groups) {
        if (!Array.isArray(g.pieces) || !g.pieces.length) throw new ReviewError('Every group needs at least one piece.');
        for (const i of g.pieces) {
          if (!r.segments[i - 1]) throw new ReviewError(`Row ${r.n} has no piece ${i}.`);
          if (seen.has(i)) throw new ReviewError(`Piece ${i} is in two groups.`);
          seen.add(i);
        }
      }
      const base = draft.features[r.featureId];
      groups.forEach((g, gi) => {
        let fid = r.featureId;
        if (gi === 0) {
          if (g.title) base.title = cleanTitle(g.title) || base.title;
          if (g.description) base.description = cleanDescription(g.description);
        } else {
          fid = cloneFeature(draft, base, {
            title: cleanTitle(g.title) || `${base.title} (part ${gi + 1})`,
            description: g.description ? cleanDescription(g.description) : base.description,
            confidence: 'high',
          });
        }
        for (const i of g.pieces) draft.assign[r.segments[i - 1].id] = fid;
      });
      delete draft.overrides[r.key];
      break;
    }
    case 'move': {
      const r = row(edit.row);
      const project = findProject(draft, edit.project, edit.new_project === true);
      if (projectJoins(draft).join[project] === r.project) throw new ReviewError(`Row ${r.n} is already in ${r.projectName}.`);
      const { key } = moveRow(draft, r, project);
      if (r.realMs < SMALL_MS) {
        const after = buildRows(draft);
        const moved = after.find((x) => x.key === key);
        const near = after.filter((x) => moved && x.project === moved.project && x.date === r.date && x.key !== key);
        if (near.length) {
          notes.push(`Row ${moved.n} (${fmtDuration(r.realMs)}) is now its own row in ${moved.projectName} on ${formatDate(r.date)}. If it is part of ${near.map((x) => `row ${x.n} “${x.title}”`).join(' or ')}, merge it in.`);
        }
      }
      break;
    }
    case 'join': {
      const { join, names } = projectJoins(draft);
      const current = buildRows(draft);
      const picked = Array.isArray(edit.rows) && edit.rows.length ? edit.rows.map(row) : current;
      const chosen = picked.filter((r) => draft.features[r.featureId].suggest);
      if (!chosen.length) throw new ReviewError('There is no suggested join for those rows.');
      const groups = suggestions(draft, current);
      const plan = [];
      for (const g of groups) {
        const mine = chosen.filter((r) => r.project === g.source);
        if (!mine.length) continue;
        const target = join[g.list[0].sug.project];
        if (g.whole && mine.length === g.list.length) {
          for (const id of Object.keys(draft.projects)) if (join[id] === g.source) draft.projects[id] = names[target];
          draft.projects[target] ||= names[target];
          notes.push(`Joined ${names[g.source]} into ${names[target]}. Later work there goes to ${names[target]} too.`);
          for (const r of mine) plan.push({ r, sug: draft.features[r.featureId].suggest, fid: r.featureId, key: r.key });
        } else {
          for (const r of mine) {
            const sug = draft.features[r.featureId].suggest;
            draft.projects[sug.project] ||= names[sug.project];
            plan.push({ r, sug, ...moveRow(draft, r, sug.project) });
            notes.push(`Moved row ${r.n} to ${names[join[sug.project]]}.`);
          }
        }
      }
      realignFeatures(draft);
      for (const { r, sug, fid, key } of plan) {
        const into = fold(draft, r.segments.map((s) => s.id), r.date, key, sug, r.realMs);
        if (into) notes.push(`“${r.title}” (${fmtDuration(r.realMs)}) went into “${into}”.`);
        delete draft.features[fid]?.suggest;
        delete draft.features[r.featureId]?.suggest;
      }
      break;
    }
    case 'keep_apart': {
      const picked = Array.isArray(edit.rows) && edit.rows.length ? edit.rows.map(row) : buildRows(draft);
      for (const r of picked) delete draft.features[r.featureId].suggest;
      break;
    }
    case 'scale_day': {
      const date = checkDate(edit.date);
      const rows = buildRows(draft).filter((r) => r.date === date);
      if (!rows.length) throw new ReviewError(`There are no rows on ${formatDate(date)}.`);
      const want = Math.round(Number(edit.minutes) / 15) * 15;
      if (!Number.isFinite(want) || want < rows.length * 15 || want > 24 * 60) throw new ReviewError(`The day's total must be between ${fmtMinutes(rows.length * 15)} (15 minutes a row) and 24 hours.`);
      const total = rows.reduce((a, r) => a + r.logMinutes, 0);
      const scaled = rows.map((r) => Math.max(15, Math.round((r.logMinutes * want) / total / 15) * 15));
      // Rounding can leave the total a little off: take the difference from the largest rows.
      let diff = want - scaled.reduce((a, b) => a + b, 0);
      const order = scaled.map((_, i) => i).sort((a, b) => scaled[b] - scaled[a]);
      for (let i = 0; diff !== 0 && i < 200; i++) {
        const k = order[i % order.length];
        const step = diff > 0 ? 15 : -15;
        if (scaled[k] + step >= 15) { scaled[k] += step; diff -= step; }
      }
      rows.forEach((r, i) => { draft.overrides[r.key] = scaled[i]; });
      draft.parallelOk = [...new Set([...(draft.parallelOk || []), date])];
      notes.push(`${formatDate(date)} now logs ${fmtMinutes(scaled.reduce((a, b) => a + b, 0))} in total, shared across its rows by their size.`);
      break;
    }
    case 'keep': {
      if (edit.date) {
        draft.parallelOk = [...new Set([...(draft.parallelOk || []), checkDate(edit.date)])];
        break;
      }
      const picked = Array.isArray(edit.rows) && edit.rows.length ? edit.rows.map(row) : buildRows(draft);
      for (const r of picked) delete draft.features[r.featureId].personal;
      break;
    }
    case 'add': {
      const project = findProject(draft, edit.project, edit.new_project === true);
      const date = checkDate(edit.date);
      const m = Math.round(Number(edit.minutes));
      if (!Number.isFinite(m) || m < 1 || m > 24 * 60) throw new ReviewError('Time must be between 1 minute and 24 hours.');
      const title = cleanTitle(edit.title);
      if (!title) throw new ReviewError('Give the work a title.');
      const [y, mo, dd] = date.split('-').map(Number);
      const start = new Date(y, mo - 1, dd).getTime();
      const id = 'm_' + crypto.randomBytes(6).toString('hex');
      draft.segments[id] = { id, session: 'manual', project, date, start, end: start + m * 60000, prompt: `Added by hand: ${title}`, blockId: id, manual: true };
      const fid = newFeatureId();
      draft.features[fid] = { id: fid, project, title, description: cleanDescription(edit.description) || '', confidence: 'high', existing: false };
      draft.assign[id] = fid;
      draft.overrides[rowKey(fid, date)] = m;
      break;
    }
    case 'move_date': {
      const r = row(edit.row);
      const date = checkDate(edit.date);
      if (date === r.date) throw new ReviewError(`Row ${r.n} is already on ${formatDate(date)}.`);
      for (const s of r.segments) {
        draft.segments[s.id].movedFrom ||= s.date;
        draft.segments[s.id].date = date;
      }
      const target = rowKey(r.featureId, date);
      if (draft.overrides[r.key] !== undefined && draft.overrides[target] === undefined) draft.overrides[target] = draft.overrides[r.key];
      delete draft.overrides[r.key];
      draft.dropped = draft.dropped.filter((k) => k !== target);
      break;
    }
    case 'rename_project': {
      const want = String(edit.project || '').trim().toLowerCase();
      const { join } = projectJoins(draft);
      const ids = [...new Set(buildRows(draft).map((r) => r.project))];
      const place = Object.keys(draft.projects).find((x) => x.toLowerCase() === want && join[x] !== x);
      const id = want
        ? (place ? join[place] : ids.find((x) => x.toLowerCase() === want || String(projectJoins(draft).names[x]).toLowerCase() === want))
        : (edit.row ? row(edit.row).project : (ids.length === 1 ? ids[0] : null));
      if (!id) throw new ReviewError(`There is no project called "${edit.project}" in this review.`);
      const name = cleanProjectName(edit.name);
      if (!name) throw new ReviewError('The new project name is empty.');
      if (place) draft.projects[place] = name;
      else for (const x of Object.keys({ ...(draft.knownProjects || {}), ...draft.projects })) {
        if (join[x] === id && (draft.projects[x] || x === id)) draft.projects[x] = name;
      }
      realignFeatures(draft);
      break;
    }
    case 'drop': {
      const r = row(edit.row);
      draft.dropped.push(r.key);
      break;
    }
    default:
      throw new ReviewError(`Unknown action: ${edit?.action}`);
  }
}
