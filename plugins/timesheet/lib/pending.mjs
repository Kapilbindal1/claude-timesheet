import { readState, readSubmitted } from './store.mjs';
import { listEventDates, readEvents } from './events.mjs';
import { deriveSegments } from './blocks.mjs';

const ACTIVE_MS = 30 * 60000;

export const isOwnCommand = (prompt) => /^\s*\/timesheet:/.test(prompt || '');

// Work already written up to some moment is cut there: what came after is pending again.
function unwrittenPart(s, done) {
  let id = s.id;
  let start = s.start;
  for (let rec = done[id]; rec; rec = done[id]) {
    if (!(rec.end < s.end)) return null;
    start = Math.max(start, rec.end);
    id = `${s.id}~${rec.end}`;
  }
  return id === s.id ? s : { ...s, id, start };
}

// Sessions that are probably still being worked in: no end recorded and activity in the last half hour.
function activeSessions(events, now) {
  const last = new Map();
  for (const ev of events) {
    const cur = last.get(ev.s);
    if (!cur || ev.t >= cur.t) last.set(ev.s, ev);
  }
  return new Set([...last.entries()].filter(([, ev]) => ev.e !== 'end' && now - ev.t < ACTIVE_MS).map(([s]) => s));
}

export function allSegments(dataDir, now = Date.now()) {
  const state = readState(dataDir);
  const events = readEvents(dataDir, listEventDates(dataDir));
  return { state, events, segments: deriveSegments(events, { idleMs: state.settings.idleMinutes * 60000, now }) };
}

// Tracked work not yet written to a timesheet. settledOnly leaves out sessions still in use, so a
// background run never writes half of a piece of work that another window is in the middle of.
export function pendingSegments(dataDir, now = Date.now(), { includeIgnored = false, includeLive = false, settledOnly = false } = {}) {
  const { state, events, segments } = allSegments(dataDir, now);
  const ignored = includeIgnored ? new Set() : new Set(state.ignored);
  const done = readSubmitted(dataDir).segments;
  const active = settledOnly ? activeSessions(events, now) : new Set();
  return segments
    .filter((s) => (includeLive || !s.live) && s.end > s.start && !active.has(s.session))
    .map((s) => unwrittenPart(s, done))
    .filter((s) => s && s.end > s.start && !(s.project && ignored.has(s.project)));
}
