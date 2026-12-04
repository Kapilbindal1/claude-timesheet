import crypto from 'node:crypto';
import fs from 'node:fs';
import { readState, updateState } from './store.mjs';
import { readSheet, sheetRows, upsertRow, removeRow, writeSheet, listMonths } from './csv.mjs';
import { projectName, projectRoot } from './project.mjs';
import { cleanTitle, cleanDescription } from './redact.mjs';
import { TYPES } from './classify.mjs';
import { quarterUp } from './sync.mjs';
import { localDate, shiftDate, formatDate, fmtDuration } from './time.mjs';

export class EntryError extends Error {}

const hoursText = (h) => fmtDuration(Math.round(h * 60) * 60000);
const cell = (t) => String(t || '').replace(/\|/g, '/').replace(/\n/g, ' ');
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthTitle = (month) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

export function allProjects(dataDir) {
  return Object.entries(readState(dataDir).projects)
    .map(([root, p]) => ({ root, name: p.name || projectName(root) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Every entry in every project's sheet between two days, read from the files (so hand edits count).
export function listRows(dataDir, { from, to }) {
  const out = [];
  for (const p of allProjects(dataDir)) {
    for (const month of listMonths(dataDir, p.root)) {
      if (month < from.slice(0, 7) || month > to.slice(0, 7)) continue;
      for (const r of sheetRows(readSheet(dataDir, p.root, month))) {
        if (r.id && r.date >= from && r.date <= to) out.push({ ...r, project: p.name, root: p.root, month });
      }
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.project.localeCompare(b.project));
}

export function renderRows(rows) {
  if (!rows.length) return 'No entries on those days.';
  const out = ['| Entry | Date | Project | Type | Title | Description | Real | Logged | Check |', '|---|---|---|---|---|---|---|---|---|'];
  for (const r of rows) out.push(`| ${r.id} | ${formatDate(r.date)} | ${cell(r.project)} | ${r.type} | ${cell(r.title)} | ${cell(r.description)} | ${hoursText(r.real)} | ${hoursText(r.logged)} | ${r.check} |`);
  return out.join('\n');
}

function checkDate(value, now) {
  const date = String(value || localDate(now)).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || localDate(new Date(`${date}T12:00:00`).getTime()) !== date) throw new EntryError('Give the day as a date, like 2026-12-04.');
  if (date > localDate(now)) throw new EntryError("Work can't be put on a day in the future.");
  return date;
}

function checkMinutes(value) {
  const m = Math.round(Number(value));
  if (!Number.isFinite(m) || m < 1 || m > 24 * 60) throw new EntryError('Time must be between 1 minute and 24 hours.');
  return m;
}

// A project by name or folder. A folder that has no timesheet yet becomes a project only when it is
// the folder the command was run in, or the user gave its path.
function findProject(dataDir, want, cwd) {
  const projects = allProjects(dataDir);
  const text = String(want || '').trim();
  if (text) {
    const hit = projects.find((p) => p.root === text || p.name.toLowerCase() === text.toLowerCase())
      || projects.filter((p) => p.name.toLowerCase().includes(text.toLowerCase()) || p.root.toLowerCase().endsWith(`/${text.toLowerCase()}`));
    if (hit && !Array.isArray(hit)) return hit;
    if (hit.length === 1) return hit[0];
    if (/^(~|\/|[a-z]:[\\/])/i.test(text)) {
      const root = projectRoot(text, cwd);
      if (root && fs.existsSync(root)) return { root, name: projectName(root) };
    }
    throw new EntryError(`"${text}" is not one of the projects with a timesheet (${projects.map((p) => p.name).join(', ') || 'none yet'}). Use the one the user means, or give the project folder's full path.`);
  }
  const root = projectRoot(cwd, cwd);
  if (!root) throw new EntryError(`This folder is not a project. Say which project: ${projects.map((p) => p.name).join(', ') || 'none have a timesheet yet'}.`);
  return { root, name: projectName(root) };
}

const remember = (dataDir, p) => updateState(dataDir, (s) => { s.projects[p.root] ||= { name: p.name }; });

// Work done outside Claude Code (a meeting, a call, a review).
export function addRow(dataDir, a, { now = Date.now(), cwd = process.cwd() } = {}) {
  const date = checkDate(a.date, now);
  const minutes = checkMinutes(a.minutes);
  const title = cleanTitle(a.title);
  if (!title) throw new EntryError('Give the work a title.');
  const p = findProject(dataDir, a.project, cwd);
  const month = date.slice(0, 7);
  const sheet = readSheet(dataDir, p.root, month);
  const hours = Math.round((minutes / 60) * 100) / 100;
  upsertRow(sheet, `m_${crypto.randomBytes(6).toString('hex')}-${date}`, {
    date, title, description: cleanDescription(a.description) || '', type: TYPES[a.type] || TYPES.other, real: hours, logged: quarterUp(hours),
  });
  writeSheet(dataDir, p.root, month, sheet);
  remember(dataDir, p);
  return `Added “${title}” to ${p.name} on ${formatDate(date)}: ${fmtDuration(minutes * 60000)}.`;
}

// Changes one entry: its logged time, title, description or type, removes it, moves it to another
// project, or clears its "personal?" mark.
export function editRow(dataDir, a, { now = Date.now(), cwd = process.cwd() } = {}) {
  const id = String(a.entry || '');
  const date = /-(\d{4}-\d{2}-\d{2})$/.exec(id)?.[1];
  if (!date) throw new EntryError('Give the entry id exactly as the entries list shows it.');
  const found = listRows(dataDir, { from: `${date.slice(0, 8)}01`, to: `${date.slice(0, 8)}31` }).find((r) => r.id === id);
  if (!found) throw new EntryError('That entry is not in a timesheet any more. List the entries again.');
  const sheet = readSheet(dataDir, found.root, found.month);
  const what = `“${found.title}” (${found.project}, ${formatDate(found.date)})`;
  if (a.remove) {
    removeRow(sheet, id);
    writeSheet(dataDir, found.root, found.month, sheet);
    return `Removed ${what}, ${hoursText(found.logged)}.`;
  }
  if (a.move) {
    const target = findProject(dataDir, a.move, cwd);
    if (target.root === found.root) throw new EntryError(`That entry is already in ${found.project}.`);
    const to = readSheet(dataDir, target.root, found.month);
    upsertRow(to, id, { date: found.date, title: found.title, description: found.description, type: found.type, real: found.real, logged: found.logged, check: found.check });
    writeSheet(dataDir, target.root, found.month, to);
    removeRow(sheet, id);
    writeSheet(dataDir, found.root, found.month, sheet);
    remember(dataDir, target);
    return `Moved ${what} to ${target.name}.`;
  }
  const fields = {};
  const done = [];
  if (a.title !== undefined) {
    fields.title = cleanTitle(a.title);
    if (!fields.title) throw new EntryError('The new title is empty.');
    done.push(`title is now “${fields.title}”`);
  }
  if (a.description !== undefined) { fields.description = cleanDescription(a.description); done.push('description updated'); }
  if (a.type !== undefined) {
    if (!TYPES[a.type]) throw new EntryError(`Type must be one of: ${Object.keys(TYPES).join(', ')}.`);
    fields.type = TYPES[a.type];
    done.push(`type is now ${fields.type}`);
  }
  if (a.minutes !== undefined) {
    const m = checkMinutes(a.minutes);
    fields.logged = Math.round((m / 60) * 100) / 100;
    done.push(`logged time ${hoursText(found.logged)} → ${fmtDuration(m * 60000)}`);
  }
  if (a.keep) { fields.check = ''; done.push('marked as work'); }
  if (!done.length) throw new EntryError('Say what to change: minutes, title, description, type, move, keep or remove.');
  upsertRow(sheet, id, fields);
  writeSheet(dataDir, found.root, found.month, sheet);
  void now;
  return `Updated ${what}: ${done.join(', ')}.`;
}

// What to say in a standup: the last day worked before today, and today so far.
export function standup(dataDir, { now = Date.now(), date = null } = {}) {
  const today = localDate(now);
  const all = listRows(dataDir, { from: shiftDate(today, -35), to: today });
  const last = date || all.map((e) => e.date).filter((d) => d < today).pop();
  const section = (d, heading) => {
    const rows = all.filter((e) => e.date === d);
    if (!rows.length) return [];
    const out = [`**${heading}, ${formatDate(d)}** (${hoursText(rows.reduce((a, e) => a + e.logged, 0))})`];
    for (const p of [...new Set(rows.map((e) => e.project))]) {
      out.push(p);
      for (const e of rows.filter((x) => x.project === p)) out.push(`- ${e.title} (${hoursText(e.logged)})${e.description ? `: ${e.description}` : ''}`);
    }
    return [...out, ''];
  };
  const lines = [
    ...(last ? section(last, date ? 'Work on' : last === shiftDate(today, -1) ? 'Yesterday' : 'Last working day') : []),
    ...(date ? [] : section(today, 'Today so far')),
  ];
  return lines.length ? lines.join('\n').trim() : 'Nothing in your timesheets for the last few weeks yet.';
}

export function daysOfMonth(month) {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(y, m, 0).getDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

const colLetter = (i) => {
  let out = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
};
const quoteTab = (t) => `'${t.replace(/'/g, "''")}'`;
const plainText = (v) => (/^[=+\-@']/.test(String(v || '')) ? `'${v}` : String(v || ''));

function tabTitles(names) {
  const used = new Set(['summary']);
  return names.map((name) => {
    const base = name.replace(/[[\]*?:/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 28) || 'Project';
    let title = base;
    for (let n = 2; used.has(title.toLowerCase()); n++) title = `${base} (${n})`;
    used.add(title.toLowerCase());
    return title;
  });
}

// One month across every project, as the finished cell values of the Google Sheets export: a
// Summary tab, then a tab per project with a row for every day of the month.
export function exportData(dataDir, month, { skip = [] } = {}) {
  if (!/^\d{4}-\d{2}$/.test(String(month))) throw new EntryError('Give the month as YYYY-MM, like 2026-12.');
  const left = new Set(skip);
  const found = [];
  for (const p of allProjects(dataDir)) {
    const rows = sheetRows(readSheet(dataDir, p.root, month)).filter((r) => r.id && r.date.startsWith(month));
    if (rows.length) found.push({ name: p.name, rows });
  }
  const days = daysOfMonth(month);
  const titles = tabTitles(found.map((p) => p.name));
  const tabs = found.map((p, i) => {
    const values = [['Date', 'Title', 'Description', 'Real time (h)', 'Logged time (h)', 'Entry ID'], ['Total', '', '', '', '', '']];
    for (const day of days) {
      const rows = p.rows.filter((r) => r.date === day && !left.has(r.id));
      if (!rows.length) values.push([day, '', '', '', '', '']);
      for (const r of rows) values.push([day, plainText(r.title), plainText(r.description), r.real, r.logged, r.id]);
    }
    values[1][3] = `=SUM(D3:D${values.length})`;
    values[1][4] = `=SUM(E3:E${values.length})`;
    return { title: titles[i], values };
  });
  const last = 2 + days.length;
  const totalCol = colLetter(tabs.length + 1);
  const cells = (t, col) => `${quoteTab(t.title)}!$${col}$3:$${col}$${t.values.length}`;
  const summary = [
    ['Date', ...tabs.map((t) => t.title), 'Total', 'Note'],
    ['Total', ...[...tabs, null].map((_, i) => `=SUM(${colLetter(i + 1)}3:${colLetter(i + 1)}${last})`), ''],
    ...days.map((day, i) => [
      day,
      ...tabs.map((t) => `=SUMIF(${cells(t, 'A')},$A${i + 3},${cells(t, 'E')})`),
      tabs.length ? `=SUM(B${i + 3}:${colLetter(tabs.length)}${i + 3})` : 0,
      '',
    ]),
  ];
  const state = readState(dataDir);
  return {
    month,
    monthTitle: monthTitle(month),
    savedName: state.exportName || null,
    fileName: state.exportName ? `Timesheet - ${monthTitle(month)} - ${state.exportName}` : null,
    filePrefix: `Timesheet - ${monthTitle(month)} - `,
    files: (state.exports || []).filter((f) => f.month === month).map((f) => ({ title: f.title, id: f.id, url: f.url || null })),
    totalColumn: totalCol,
    projects: found.map((p, i) => ({ tab: titles[i], entries: p.rows.filter((r) => !left.has(r.id)).length, loggedHours: Math.round(p.rows.filter((r) => !left.has(r.id)).reduce((a, r) => a + r.logged, 0) * 100) / 100 })),
    toCheck: found.flatMap((p) => p.rows.filter((r) => r.check && !left.has(r.id)).map((r) => ({ project: p.name, entry: r.id, date: r.date, title: r.title, description: r.description, logged: r.logged }))),
    sheets: [{ title: 'Summary', values: summary }, ...tabs],
  };
}
