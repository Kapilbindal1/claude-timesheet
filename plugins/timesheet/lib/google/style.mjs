const hex = (h) => ({
  red: parseInt(h.slice(1, 3), 16) / 255,
  green: parseInt(h.slice(3, 5), 16) / 255,
  blue: parseInt(h.slice(5, 7), 16) / 255,
});

export const FONT = 'Inter';
const INK = '#1F2937';
const MUTED = '#64748B';
const HEADER_BG = '#1E293B';
const HEADER_INK = '#FFFFFF';
const TOTAL_BG = '#EEF2FF';
const TOTAL_INK = '#312E81';
const LINE = '#E2E8F0';
const DAY_OFF = '#FEF3C7';
const HOLIDAY = '#FFE4E6';
const HOLIDAY_INK = '#9F1239';
const NO_WORK = '#FBEFF1';
const TAB_COLORS = ['#4F46E5', '#0D9488', '#D97706', '#0284C7', '#7C3AED', '#059669', '#DB2777', '#475569'];
export function tabColorFor(seed) {
  let h = 0;
  for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TAB_COLORS[h % TAB_COLORS.length];
}
const DATE_PATTERN = 'ddd d mmm yyyy';
const HOURS_PATTERN = '0.00;-0.00;""';
const OVERVIEW_HOURS_PATTERN = '0.00;-0.00;"–"';

export function colLetter(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const color = (h) => ({ rgbColor: hex(h) });
const range = (sheetId, r0, r1, c0, c1) => ({
  sheetId,
  ...(r0 != null ? { startRowIndex: r0 } : {}),
  ...(r1 != null ? { endRowIndex: r1 } : {}),
  ...(c0 != null ? { startColumnIndex: c0 } : {}),
  ...(c1 != null ? { endColumnIndex: c1 } : {}),
});
const fmt = (r, userEnteredFormat, fields) => ({ repeatCell: { range: r, cell: { userEnteredFormat }, fields: `userEnteredFormat(${fields})` } });
const width = (sheetId, start, end, px) => ({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: start, endIndex: end }, properties: { pixelSize: px }, fields: 'pixelSize' } });
const rowHeight = (sheetId, start, end, px) => ({ updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: start, endIndex: end }, properties: { pixelSize: px }, fields: 'pixelSize' } });
const sheetProps = (sheetId, frozenRows, frozenCols = 0) => ({
  updateSheetProperties: {
    properties: { sheetId, gridProperties: { frozenRowCount: frozenRows, frozenColumnCount: frozenCols, hideGridlines: true } },
    fields: 'gridProperties.frozenRowCount,gridProperties.frozenColumnCount,gridProperties.hideGridlines',
  },
});
const base = (sheetId) => fmt(
  { sheetId },
  { textFormat: { fontFamily: FONT, fontSize: 10, foregroundColorStyle: color(INK) }, verticalAlignment: 'MIDDLE', padding: { top: 6, bottom: 6, left: 10, right: 10 } },
  'textFormat,verticalAlignment,padding',
);
const header = (r) => fmt(
  r,
  { backgroundColorStyle: color(HEADER_BG), textFormat: { fontFamily: FONT, fontSize: 10, bold: true, foregroundColorStyle: color(HEADER_INK) }, verticalAlignment: 'MIDDLE' },
  'backgroundColorStyle,textFormat,verticalAlignment',
);
const totalRow = (r) => fmt(
  r,
  { backgroundColorStyle: color(TOTAL_BG), textFormat: { fontFamily: FONT, fontSize: 10, bold: true, foregroundColorStyle: color(TOTAL_INK) } },
  'backgroundColorStyle,textFormat',
);

export function monthTabRequests(sheetId) {
  return [
    sheetProps(sheetId, 2),
    base(sheetId),
    header(range(sheetId, 0, 1, 0, 6)),
    fmt(range(sheetId, 0, 2, 3, 5), { horizontalAlignment: 'RIGHT' }, 'horizontalAlignment'),
    totalRow(range(sheetId, 1, 2, 0, 6)),
    fmt(range(sheetId, 2, null, 0, 1), { numberFormat: { type: 'DATE', pattern: DATE_PATTERN }, horizontalAlignment: 'LEFT', textFormat: { foregroundColorStyle: color(MUTED) } }, 'numberFormat,horizontalAlignment,textFormat.foregroundColorStyle'),
    fmt(range(sheetId, 2, null, 1, 2), { textFormat: { bold: true }, wrapStrategy: 'WRAP' }, 'textFormat.bold,wrapStrategy'),
    fmt(range(sheetId, 2, null, 2, 3), { textFormat: { foregroundColorStyle: color(MUTED) }, wrapStrategy: 'WRAP' }, 'textFormat.foregroundColorStyle,wrapStrategy'),
    fmt(range(sheetId, 1, null, 3, 5), { numberFormat: { type: 'NUMBER', pattern: HOURS_PATTERN }, horizontalAlignment: 'RIGHT' }, 'numberFormat,horizontalAlignment'),
    fmt(range(sheetId, 2, null, 4, 5), { textFormat: { bold: true } }, 'textFormat.bold'),
    fmt(range(sheetId, 2, null, 5, 6), { textFormat: { fontSize: 8, foregroundColorStyle: color(MUTED) } }, 'textFormat.fontSize,textFormat.foregroundColorStyle'),
    width(sheetId, 0, 1, 130),
    width(sheetId, 1, 2, 300),
    width(sheetId, 2, 3, 460),
    width(sheetId, 3, 5, 120),
    width(sheetId, 5, 6, 220),
    rowHeight(sheetId, 0, 2, 36),
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 5, endIndex: 6 }, properties: { hiddenByUser: true }, fields: 'hiddenByUser' } },
    { addProtectedRange: { protectedRange: { range: range(sheetId, null, null, 5, 6), description: 'Used by the Timesheet plugin to avoid duplicate entries. Please leave it as it is.', warningOnly: true } } },
  ];
}

export function overviewRequests(sheetId, columnCount, rowCount) {
  const last = columnCount - 1;
  return [
    sheetProps(sheetId, 2, 1),
    { updateBorders: { range: { sheetId }, top: { style: 'NONE' }, bottom: { style: 'NONE' }, innerHorizontal: { style: 'NONE' } } },
    base(sheetId),
    fmt({ sheetId }, { backgroundColorStyle: color('#FFFFFF'), textFormat: { bold: false } }, 'backgroundColorStyle,textFormat.bold'),
    header(range(sheetId, 0, 1, 0, columnCount)),
    fmt(range(sheetId, 0, null, 1, last), { horizontalAlignment: 'RIGHT' }, 'horizontalAlignment'),
    fmt(range(sheetId, 0, null, last, last + 1), { horizontalAlignment: 'LEFT' }, 'horizontalAlignment'),
    totalRow(range(sheetId, 1, 2, 0, columnCount)),
    fmt(range(sheetId, 2, null, 0, 1), { numberFormat: { type: 'DATE', pattern: DATE_PATTERN }, textFormat: { foregroundColorStyle: color(MUTED) } }, 'numberFormat,textFormat.foregroundColorStyle'),
    fmt(range(sheetId, 1, null, 1, last), { numberFormat: { type: 'NUMBER', pattern: OVERVIEW_HOURS_PATTERN } }, 'numberFormat'),
    fmt(range(sheetId, 2, null, last - 1, last), { textFormat: { bold: true } }, 'textFormat.bold'),
    fmt(range(sheetId, 2, null, last, last + 1), { textFormat: { foregroundColorStyle: color(HOLIDAY_INK) } }, 'textFormat.foregroundColorStyle'),
    { updateBorders: { range: range(sheetId, 1, Math.max(rowCount, 3), 0, columnCount), innerHorizontal: { style: 'SOLID', colorStyle: color(LINE) }, bottom: { style: 'SOLID', colorStyle: color(LINE) } } },
    width(sheetId, 0, 1, 150),
    width(sheetId, 1, last, 140),
    width(sheetId, last, last + 1, 200),
    rowHeight(sheetId, 0, 1, 36),
  ];
}

// Conditional formatting, first matching rule wins. Every rule of ours starts with OURS,
// so they can be found and replaced without touching rules the user added.
const OURS = '=AND($A3<>"",';
const offTest = (daysOff) => (daysOff?.length ? `OR(${daysOff.map((d) => `WEEKDAY($A3)=${d + 1}`).join(',')})` : null);
const cfRule = (r, test, bg, ink) => ({
  ranges: [r],
  booleanRule: {
    condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: `${OURS}${test})` }] },
    format: { backgroundColorStyle: color(bg), ...(ink ? { textFormat: { foregroundColorStyle: color(ink) } } : {}) },
  },
});

// Days off (Saturday and Sunday unless changed) are always yellow, worked or not. A past working
// day with no work in any project is a dull light pink; "any project" is read from the Summary tab.
export function monthTabRules(sheetId, daysOff, summary) {
  const dateCol = range(sheetId, 2, null, 0, 1);
  const all = range(sheetId, 2, null, 0, 6);
  const off = offTest(daysOff);
  const ref = (col) => `INDIRECT("'${summary.title.replace(/'/g, "''")}'!$${col}$3:$${col}")`;
  const idle = summary && `$A3<TODAY(),$B3="",$E3="",SUMIF(${ref('A')},$A3,${ref(colLetter(summary.columnCount - 2))})=0`;
  return [
    cfRule(all, 'OR($F3="holiday",$F3="leave")', HOLIDAY, HOLIDAY_INK),
    off && cfRule(dateCol, `$A3=$A2,${off}`, DAY_OFF, DAY_OFF),
    cfRule(dateCol, '$A3=$A2', '#FFFFFF', '#FFFFFF'),
    off && cfRule(all, off, DAY_OFF),
    idle && cfRule(all, idle, NO_WORK),
  ].filter(Boolean);
}

export function overviewRules(sheetId, daysOff, columnCount) {
  const all = range(sheetId, 2, null, 0, columnCount);
  const note = colLetter(columnCount - 1);
  const total = colLetter(columnCount - 2);
  const off = offTest(daysOff);
  return [
    cfRule(all, `$${note}3<>""`, HOLIDAY),
    off && cfRule(all, off, DAY_OFF),
    cfRule(all, `$A3<TODAY(),N($${total}3)=0`, NO_WORK),
  ].filter(Boolean);
}

export const isOurRule = (rule) => (rule?.booleanRule?.condition?.values?.[0]?.userEnteredValue || '').startsWith(OURS);
export const ruleSignature = (rule) => JSON.stringify([
  rule.booleanRule.condition.values[0].userEnteredValue,
  rule.ranges.map((r) => [r.startRowIndex || 0, r.startColumnIndex || 0, r.endColumnIndex ?? null]),
]);
