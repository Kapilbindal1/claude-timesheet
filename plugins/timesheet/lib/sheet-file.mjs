import { workbook, colLetter } from './xlsx.mjs';

// The month's export as a spreadsheet file in the finalized design. exportData gives the cell
// values of each tab; this adds the look: colours, widths, frozen rows, the hidden Entry ID
// column, and the rules that colour weekends and empty past days.

const INK = '#1F2937';
const MUTED = '#64748B';
const HEADER_BG = '#1E293B';
const TOTAL_BG = '#EEF2FF';
const TOTAL_INK = '#312E81';
const LINE = '#E2E8F0';
const DAY_OFF = '#FEF3C7';
const NO_WORK = '#FBEFF1';
const TAB_COLORS = ['#4F46E5', '#0D9488', '#D97706', '#0284C7', '#7C3AED', '#059669', '#DB2777', '#475569'];
const DATE = 'ddd d mmm yyyy';
const HOURS = '0.00;-0.00;""';
const SUMMARY_HOURS = '0.00;-0.00;"–"';
const EPOCH = Date.UTC(1899, 11, 30);
const WEEKEND = 'OR(WEEKDAY($A3)=7,WEEKDAY($A3)=1)';
const ROW_36PX = 27;

const serial = (date) => {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / 86400000);
};

function cell(v, col, style) {
  if (typeof v === 'string' && v.startsWith('=')) return { value: v.slice(1), formula: true, style };
  if (col === 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(v))) return { value: serial(v), style };
  if (typeof v === 'string' && /^'[=+\-@']/.test(v)) return { value: v.slice(1), style };
  return { value: v, style };
}

function projectSheet(tab, color, summaryTitle, totalColumn, summaryLast) {
  const last = tab.values.length;
  const style = (r, c) => {
    const right = c === 3 || c === 4 ? { align: 'right' } : {};
    if (r === 0) return { fill: HEADER_BG, color: '#FFFFFF', bold: true, ...right };
    if (r === 1) return { fill: TOTAL_BG, color: TOTAL_INK, bold: true, ...right, ...(right.align ? { format: HOURS } : {}) };
    if (c === 0) return { format: DATE, align: 'left', color: MUTED };
    if (c === 1) return { bold: true, wrap: true };
    if (c === 2) return { color: MUTED, wrap: true };
    if (c === 3) return { format: HOURS, align: 'right' };
    if (c === 4) return { format: HOURS, align: 'right', bold: true };
    return { color: MUTED };
  };
  const ref = (col) => `'${summaryTitle.replace(/'/g, "''")}'!$${col}$3:$${col}$${summaryLast}`;
  return {
    title: tab.title,
    tabColor: color,
    rows: tab.values.map((row, r) => row.map((v, c) => cell(v, c, style(r, c)))),
    columns: [{ px: 130 }, { px: 300 }, { px: 460 }, { px: 120 }, { px: 120 }, { px: 220, hidden: true }],
    rowHeights: { 0: ROW_36PX, 1: ROW_36PX },
    frozenRows: 2,
    // First match wins: a repeated date is hidden, weekends are yellow, and a past working day
    // with no entry in any project is light pink.
    rules: [
      { range: `A3:A${last}`, formula: `AND($A3<>"",$A3=$A2,${WEEKEND})`, fill: DAY_OFF, color: DAY_OFF },
      { range: `A3:A${last}`, formula: 'AND($A3<>"",$A3=$A2)', fill: '#FFFFFF', color: '#FFFFFF' },
      { range: `A3:F${last}`, formula: `AND($A3<>"",${WEEKEND})`, fill: DAY_OFF },
      { range: `A3:F${last}`, formula: `AND($A3<>"",$A3<TODAY(),$B3="",$E3="",SUMIF(${ref('A')},$A3,${ref(totalColumn)})=0)`, fill: NO_WORK },
    ],
  };
}

function summarySheet(tab) {
  const columns = tab.values[0].length;
  const lastCol = columns - 1;
  const last = tab.values.length;
  const style = (r, c) => {
    const align = c === 0 || c === lastCol ? 'left' : 'right';
    if (r === 0) return { fill: HEADER_BG, color: '#FFFFFF', bold: true, align };
    if (r === 1) return { fill: TOTAL_BG, color: TOTAL_INK, bold: true, align, line: LINE, ...(c > 0 && c < lastCol ? { format: SUMMARY_HOURS } : {}) };
    if (c === 0) return { format: DATE, align: 'left', color: MUTED, line: LINE };
    if (c === lastCol) return { align: 'left', line: LINE };
    return { format: SUMMARY_HOURS, align: 'right', line: LINE, color: INK, ...(c === lastCol - 1 ? { bold: true } : {}) };
  };
  const all = `A3:${colLetter(lastCol)}${last}`;
  return {
    title: tab.title,
    tabColor: HEADER_BG,
    rows: tab.values.map((row, r) => row.map((v, c) => cell(v, c, style(r, c)))),
    columns: tab.values[0].map((_, c) => ({ px: c === 0 ? 150 : c === lastCol ? 200 : 140 })),
    rowHeights: { 0: ROW_36PX, 1: ROW_36PX },
    frozenRows: 2,
    frozenCols: 1,
    rules: [
      { range: all, formula: `AND($A3<>"",${WEEKEND})`, fill: DAY_OFF },
      { range: all, formula: `AND($A3<>"",$A3<TODAY(),N($${colLetter(lastCol - 1)}3)=0)`, fill: NO_WORK },
    ],
  };
}

// data: what exportData returns. Returns the .xlsx file as a Buffer.
export function exportFile(data) {
  const [summary, ...projects] = data.sheets;
  return workbook([
    summarySheet(summary),
    ...projects.map((t, i) => projectSheet(t, TAB_COLORS[i % TAB_COLORS.length], summary.title, data.totalColumn, summary.values.length)),
  ]);
}
