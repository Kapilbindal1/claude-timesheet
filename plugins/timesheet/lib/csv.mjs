import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SHEET_DIR } from './project.mjs';
import { ensurePrivateDir } from './paths.mjs';

export const COLUMNS = ['Date', 'Title', 'Description', 'Type', 'Real hours', 'Logged hours', 'Check', 'Entry ID'];
const KEYS = ['date', 'title', 'description', 'type', 'real', 'logged', 'check', 'id'];
const MONTH_FILE = /^(\d{4}-\d{2})\.csv$/;

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c !== ''));
}

const quote = (v) => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const formatCsv = (rows) => rows.map((r) => r.map(quote).join(',')).join('\n') + '\n';

// Text that a spreadsheet would run as a formula is written as plain text.
const safeText = (v) => (/^[=+\-@]/.test(String(v || '')) ? `'${v}` : String(v || ''));
const hours = (v) => (Math.round((Number(v) || 0) * 100) / 100).toFixed(2);

// Dates come back from spreadsheet apps in other shapes; rows are matched by Entry ID, so a date
// that cannot be read only affects where the row sorts.
export function readDate(v) {
  const s = String(v || '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(s);
  if (m && Number(m[2]) > 12) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  if (m && Number(m[1]) > 12) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}

export const sheetDir = (root) => path.join(root, SHEET_DIR);
export const sheetFile = (root, month) => path.join(sheetDir(root), `${month}.csv`);
export const projectKey = (root) => crypto.createHash('sha1').update(String(root)).digest('hex').slice(0, 12);
const backupDir = (dataDir, root) => path.join(dataDir, 'sheets', projectKey(root));
const backupFile = (dataDir, root, month) => path.join(backupDir(dataDir, root), `${month}.csv`);

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

// A sheet keeps the file's own header and cells, so columns a user added or moved are preserved.
function toSheet(text) {
  const table = parseCsv(text || '');
  const header = table.length ? table[0].map((h) => h.trim()) : [...COLUMNS];
  for (const c of COLUMNS) if (!header.some((h) => h.toLowerCase() === c.toLowerCase())) header.push(c);
  const at = Object.fromEntries(KEYS.map((k, i) => [k, header.findIndex((h) => h.toLowerCase() === COLUMNS[i].toLowerCase())]));
  const rows = table.slice(1).map((r) => { const cells = [...r]; while (cells.length < header.length) cells.push(''); return cells; });
  return { header, at, rows };
}

export function readSheet(dataDir, root, month) {
  let text = readText(sheetFile(root, month));
  if (text === null) text = readText(backupFile(dataDir, root, month));
  return toSheet(text);
}

export const rowOf = (sheet, cells) => ({
  date: readDate(cells[sheet.at.date]),
  title: String(cells[sheet.at.title] || '').replace(/^'(?=[=+\-@])/, ''),
  description: String(cells[sheet.at.description] || '').replace(/^'(?=[=+\-@])/, ''),
  type: cells[sheet.at.type] || '',
  real: Number(cells[sheet.at.real]) || 0,
  logged: Number(cells[sheet.at.logged]) || 0,
  check: cells[sheet.at.check] || '',
  id: cells[sheet.at.id] || '',
});

export const sheetRows = (sheet) => sheet.rows.map((cells) => rowOf(sheet, cells));

// Sets the given fields of the row with this Entry ID, adding the row when it is not there.
export function upsertRow(sheet, id, fields) {
  let cells = sheet.rows.find((r) => r[sheet.at.id] === id);
  if (!cells) {
    cells = sheet.header.map(() => '');
    cells[sheet.at.id] = id;
    sheet.rows.push(cells);
  }
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || sheet.at[k] === undefined) continue;
    cells[sheet.at[k]] = k === 'real' || k === 'logged' ? hours(v) : k === 'title' || k === 'description' ? safeText(v) : String(v ?? '');
  }
  return rowOf(sheet, cells);
}

export function removeRow(sheet, id) {
  const before = sheet.rows.length;
  sheet.rows = sheet.rows.filter((r) => r[sheet.at.id] !== id);
  return sheet.rows.length < before;
}

function writeAtomic(file, text, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}

// Writes the month's sheet into the project folder and keeps a copy in the plugin's own data, so a
// deleted or cleaned project folder gets its sheet back on the next write. The timesheet folder
// ignores itself in git, so nothing in it is ever committed.
export function writeSheet(dataDir, root, month, sheet) {
  const order = sheet.rows.map((cells, i) => ({ cells, i, date: readDate(cells[sheet.at.date]) || '9999' }));
  order.sort((a, b) => a.date.localeCompare(b.date) || a.i - b.i);
  sheet.rows = order.map((o) => o.cells);
  const text = formatCsv([sheet.header, ...sheet.rows]);
  ensurePrivateDir(backupDir(dataDir, root));
  writeAtomic(backupFile(dataDir, root, month), text, 0o600);
  if (!fs.existsSync(root)) return false;
  const dir = sheetDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  writeAtomic(sheetFile(root, month), text);
  return true;
}

export function listMonths(dataDir, root) {
  const out = new Set();
  for (const dir of [sheetDir(root), backupDir(dataDir, root)]) {
    try { for (const f of fs.readdirSync(dir)) { const m = MONTH_FILE.exec(f); if (m) out.add(m[1]); } } catch {}
  }
  return [...out].sort();
}
