import crypto from 'node:crypto';
import path from 'node:path';
import { readState, updateState, readSubmitted, writeJsonAtomic } from './store.mjs';
import { ReviewError } from './review.mjs';
import { finishSheets } from './submit.mjs';
import { makeApi, ensureFolder, ensureMonthFile, projectKey } from './google/account.mjs';
import { planMonth, readModel, isEntryId, monthOf, FIRST_ROW } from './google/layout.mjs';
import { cleanTitle, cleanDescription } from './redact.mjs';
import { localDate, shiftDate, formatDate, fmtDuration } from './time.mjs';

const hoursText = (h) => fmtDuration(Math.round(h * 60) * 60000);
const cell = (t) => String(t || '').replace(/\|/g, '/').replace(/\n/g, ' ');

function monthsBetween(from, to) {
  const out = [];
  for (let m = monthOf(from); m <= monthOf(to);) {
    out.push(m);
    const [y, mo] = m.split('-').map(Number);
    m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  }
  return out;
}

// Entries the plugin wrote, read back from the sheets (so hand edits made there are seen).
export async function listEntries(dataDir, { from, to, fetchImpl = fetch } = {}) {
  const api = makeApi(dataDir, fetchImpl);
  const folder = await ensureFolder(dataDir, api);
  const out = [];
  for (const month of monthsBetween(from, to)) {
    const sheet = await ensureMonthFile(dataDir, api, folder, month, { create: false });
    if (!sheet) continue;
    for (const tab of sheet.tabs.filter((t) => t.project)) {
      const values = await api.monthRows(sheet.id, tab.title);
      readModel(values).forEach((m, i) => {
        if (!m.date || !isEntryId(m.id) || m.date < from || m.date > to) return;
        out.push({
          id: m.id, date: m.date, project: tab.title, title: String(values[i][1] ?? ''), description: String(values[i][2] ?? ''),
          real: m.real, logged: m.logged, fileId: sheet.id, sheetId: tab.sheetId, row: FIRST_ROW + i, url: sheet.url,
          alone: readModel(values).filter((x) => x.date === m.date).length === 1,
        });
      });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.project.localeCompare(b.project) || a.row - b.row);
}

export function renderEntries(entries) {
  if (!entries.length) return 'No submitted entries on those days.';
  const out = ['| Entry | Date | Project | Feature | Description | Log |', '|---|---|---|---|---|---|'];
  for (const e of entries) out.push(`| ${e.id} | ${formatDate(e.date)} | ${cell(e.project)} | ${cell(e.title)} | ${cell(e.description)} | ${hoursText(e.logged)} |`);
  return out.join('\n');
}

const dateOfEntry = (id) => /-(\d{4}-\d{2}-\d{2})-\d+$/.exec(String(id))?.[1] || null;

// Changes one entry already in the sheet: its logged time, title or description, or removes it.
export async function editEntry(dataDir, { entry, minutes, title, description, remove }, { fetchImpl = fetch } = {}) {
  const date = dateOfEntry(entry);
  if (!date) throw new ReviewError('Give the entry id exactly as entries_list shows it.');
  const found = (await listEntries(dataDir, { from: date.slice(0, 8) + '01', to: date.slice(0, 8) + '31', fetchImpl })).find((e) => e.id === entry);
  if (!found) throw new ReviewError('That entry is not in the sheet any more. Call entries_list again.');
  const api = makeApi(dataDir, fetchImpl);
  const what = `“${found.title}” (${found.project}, ${formatDate(found.date)})`;
  if (remove === true) {
    await api.batch(found.fileId, [found.alone
      ? { updateCells: { start: { sheetId: found.sheetId, rowIndex: found.row, columnIndex: 1 }, rows: [{ values: [1, 2, 3, 4, 5].map(() => ({})) }], fields: 'userEnteredValue' } }
      : { deleteDimension: { range: { sheetId: found.sheetId, dimension: 'ROWS', startIndex: found.row, endIndex: found.row + 1 } } }]);
    return `Removed ${what}, ${hoursText(found.logged)}. ${found.url}`;
  }
  const cells = [];
  const done = [];
  const put = (columnIndex, value) => cells.push({ updateCells: { start: { sheetId: found.sheetId, rowIndex: found.row, columnIndex }, rows: [{ values: [{ userEnteredValue: value }] }], fields: 'userEnteredValue' } });
  if (title !== undefined) {
    const t = cleanTitle(title);
    if (!t) throw new ReviewError('The new title is empty.');
    put(1, { stringValue: t });
    done.push(`title is now “${t}”`);
  }
  if (description !== undefined) {
    put(2, { stringValue: cleanDescription(description) });
    done.push('description updated');
  }
  if (minutes !== undefined) {
    const m = Math.round(Number(minutes));
    if (!Number.isFinite(m) || m < 1 || m > 24 * 60) throw new ReviewError('Time must be between 1 minute and 24 hours.');
    put(4, { numberValue: Math.round((m / 60) * 100) / 100 });
    done.push(`logged time ${hoursText(found.logged)} → ${fmtDuration(m * 60000)}`);
  }
  if (!cells.length) throw new ReviewError('Say what to change: minutes, title, description, or remove.');
  await api.batch(found.fileId, cells);
  return `Updated ${what}: ${done.join(', ')}. ${found.url}`;
}

// Work done outside Claude Code (a meeting, a call, a review), written straight to the sheet.
export async function addEntry(dataDir, { project, date, minutes, title, description, new_project: newProject }, { fetchImpl = fetch, now = Date.now() } = {}) {
  const day = String(date || localDate(now));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || localDate(new Date(`${day}T12:00:00`).getTime()) !== day) throw new ReviewError('Give the day as a date, like 2026-12-04.');
  if (day > localDate(now)) throw new ReviewError("Work can't be put on a day in the future.");
  const m = Math.round(Number(minutes));
  if (!Number.isFinite(m) || m < 1 || m > 24 * 60) throw new ReviewError('Time must be between 1 minute and 24 hours.');
  const name = cleanTitle(title);
  if (!name) throw new ReviewError('Give the work a title.');

  const state = readState(dataDir);
  const want = String(project || '').trim();
  const known = Object.entries(state.renames);
  let hit = known.find(([id, n]) => id === want || String(n).toLowerCase() === want.toLowerCase());
  if (!hit) {
    const clean = want.replace(/[[\]*?:/\\`<>{}|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!clean || newProject !== true) {
      throw new ReviewError(`"${want}" is not one of the projects in the timesheet (${known.map(([, n]) => n).join(', ') || 'none yet'}). Use the one the user means; pass new_project: true only if they clearly named a new project.`);
    }
    hit = [`name:${clean}`, clean];
  }
  const [id, projectName] = hit;

  const api = makeApi(dataDir, fetchImpl);
  const folder = await ensureFolder(dataDir, api);
  const month = monthOf(day);
  const sheet = await ensureMonthFile(dataDir, api, folder, month);
  const tab = sheet.tabs.find((t) => t.project === projectKey(id)) || await api.addProjectTab(sheet, month, projectKey(id), projectName);
  const hours = Math.round((m / 60) * 100) / 100;
  const entryId = `m_${crypto.randomBytes(6).toString('hex')}-${day}-1`;
  const ops = planMonth(await api.monthRows(sheet.id, tab.title), [{ entryId, date: day, title: name, description: cleanDescription(description) || '', realHours: hours, loggedHours: hours }]);
  await api.applyMonthOps(sheet.id, tab.sheetId, ops);
  const submitted = readSubmitted(dataDir);
  submitted.entries.push(entryId);
  writeJsonAtomic(path.join(dataDir, 'submitted.json'), submitted);
  updateState(dataDir, (s) => { s.renames[id] = projectName; });
  try { await finishSheets(dataDir, api, folder, new Set([month])); } catch {}
  return `Added “${name}” to ${tab.title} on ${formatDate(day)}: ${fmtDuration(m * 60000)}. ${sheet.url}`;
}

// What to say in a standup: the last day worked before today, and today so far, as the sheet has them.
export async function standup(dataDir, { now = Date.now(), date = null, fetchImpl = fetch } = {}) {
  const today = localDate(now);
  const all = await listEntries(dataDir, { from: shiftDate(today, -35), to: today, fetchImpl });
  const last = date || all.map((e) => e.date).filter((d) => d < today).pop();
  const section = (d, heading) => {
    const rows = all.filter((e) => e.date === d);
    if (!rows.length) return [];
    const out = [`**${heading}, ${formatDate(d)}** (${hoursText(rows.reduce((a, e) => a + e.logged, 0))})`];
    for (const p of [...new Set(rows.map((e) => e.project))]) {
      out.push(`${p}`);
      for (const e of rows.filter((x) => x.project === p)) out.push(`- ${e.title} (${hoursText(e.logged)})${e.description ? `: ${e.description}` : ''}`);
    }
    return [...out, ''];
  };
  const lines = [
    ...(last ? section(last, last === shiftDate(today, -1) ? 'Yesterday' : 'Last working day') : []),
    ...(date ? [] : section(today, 'Today so far')),
  ];
  if (!lines.length) return 'Nothing in your timesheet for the last few weeks yet.';
  const link = all.filter((e) => e.date === (last || today)).map((e) => e.url)[0];
  return [...lines, link ? `Timesheet: ${link}` : ''].join('\n').trim();
}
