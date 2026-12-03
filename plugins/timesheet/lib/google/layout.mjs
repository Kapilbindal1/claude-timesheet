// Month-tab layout for a project timesheet:
//   row 1: headers, row 2: month total, then one row per day of the month.
// Work fills the empty row of its day; more work on the same day gets new rows just below.
// Holiday or leave fills the empty row of its day with a label. Rows that already hold
// anything (work, labels, or text typed by hand) are never changed.

export const FIRST_ROW = 2;
export const LABEL_KINDS = { holiday: 'Holiday', leave: 'Leave' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const EPOCH = Date.UTC(1899, 11, 30);
const pad = (n) => String(n).padStart(2, '0');

export const monthOf = (date) => date.slice(0, 7);
export const monthTitle = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

export function daysOfMonth(month) {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${pad(i + 1)}`);
}

export function toSerial(date) {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / 86400000);
}

export function fromSerial(n) {
  const d = new Date(EPOCH + Math.round(n) * 86400000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export const labelText = (label) => (label.note ? `${LABEL_KINDS[label.kind]}: ${label.note}` : LABEL_KINDS[label.kind]);

export function readModel(values) {
  return (values || []).map((r) => ({
    date: typeof r[0] === 'number' ? fromSerial(r[0]) : null,
    filled: [1, 2, 3, 4, 5].some((i) => r[i] !== undefined && r[i] !== null && String(r[i]) !== ''),
    id: r[5] ? String(r[5]) : '',
  }));
}

// entries: [{ date, entryId, ... }], labels: [{ date, kind, note }]
// Returns ops to apply in order: { op: 'insert', row } | { op: 'entry', row, entry } | { op: 'label', row, label }
export function planMonth(values, entries, labels = []) {
  const model = readModel(values);
  const ops = [];
  const present = new Set(model.map((r) => r.id).filter(Boolean));
  const emptyRowOf = (date) => model.findIndex((r) => r.date === date && !r.filled);

  for (const label of [...labels].sort((a, b) => a.date.localeCompare(b.date))) {
    const i = emptyRowOf(label.date);
    if (i < 0) continue;
    model[i] = { date: label.date, filled: true, id: label.kind };
    ops.push({ op: 'label', row: FIRST_ROW + i, label });
  }

  for (const entry of [...entries].sort((a, b) => a.date.localeCompare(b.date))) {
    if (present.has(entry.entryId)) continue;
    let i = emptyRowOf(entry.date);
    if (i < 0) {
      let after = -1;
      model.forEach((r, k) => { if (r.date && r.date <= entry.date) after = k; });
      i = after + 1;
      model.splice(i, 0, { date: entry.date, filled: true, id: entry.entryId });
      ops.push({ op: 'insert', row: FIRST_ROW + i });
    } else {
      model[i] = { date: entry.date, filled: true, id: entry.entryId };
    }
    present.add(entry.entryId);
    ops.push({ op: 'entry', row: FIRST_ROW + i, entry });
  }
  return ops;
}

export const isEntryId = (id) => Boolean(id) && !Object.hasOwn(LABEL_KINDS, id);
