import { readState, updateState } from './store.mjs';

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function parseDays(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(/[\s,]+/);
  const out = new Set();
  for (const raw of list) {
    const v = String(raw).trim().toLowerCase();
    if (!v || v === 'none' || v === 'and') continue;
    if (/^[0-6]$/.test(v)) { out.add(Number(v)); continue; }
    const i = DAY_NAMES.findIndex((d) => v.length >= 2 && d.toLowerCase().startsWith(v));
    if (i < 0) throw new Error(`"${raw}" is not a day of the week.`);
    out.add(i);
  }
  return [...out].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
}

export const describeDays = (days) => (days.length ? days.map((d) => DAY_NAMES[d]).join(', ') : 'none (you work every day)');

export function weekday(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
}

export const isDayOff = (date, days) => Array.isArray(days) && days.includes(weekday(date));

export const DEFAULT_DAYS_OFF = [6, 0];

export function readDaysOff(dataDir) {
  const d = readState(dataDir).settings.daysOff;
  return Array.isArray(d) ? d : DEFAULT_DAYS_OFF;
}

export function saveDaysOff(dataDir, days) {
  updateState(dataDir, (s) => {
    if (JSON.stringify(s.settings.daysOff) !== JSON.stringify(days)) s.rulesDirty = true;
    s.settings.daysOff = days;
  });
  return days;
}

// Day labels: holiday or leave (written into the sheets), or none (a day without Claude work; not asked again).
export const LABELS = ['holiday', 'leave', 'none'];

export function readDayLabels(dataDir) {
  return readState(dataDir).dayLabels || {};
}

export function saveDayLabels(dataDir, list) {
  updateState(dataDir, (s) => {
    s.dayLabels ||= {};
    s.labelsPending ||= [];
    for (const { date, kind, note } of list) {
      s.dayLabels[date] = { kind, ...(note ? { note } : {}) };
      if (kind !== 'none' && !s.labelsPending.includes(date)) s.labelsPending.push(date);
    }
  });
}

export function markRulesDirty(dataDir) {
  updateState(dataDir, (s) => { s.rulesDirty = true; });
}
