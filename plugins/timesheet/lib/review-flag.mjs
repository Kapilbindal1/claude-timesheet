import { updateState, readState } from './store.mjs';
import { pendingSegments } from './review.mjs';
import { localDate } from './time.mjs';

// "Review needed" when finished days (before today) have work that was not submitted.
// Worked out at most once a day by the hooks, and again after each submit.
export function refreshReviewFlag(dataDir, now = Date.now(), { force = false } = {}) {
  const today = localDate(now);
  if (!force && readState(dataDir).reviewFlag?.date === today) return readState(dataDir).reviewFlag;
  const state = readState(dataDir);
  const needed = Number(state.settings.autoHours) > 0
    ? Object.keys(state.parked).length > 0
    : pendingSegments(dataDir, now).some((s) => s.date < today && !/^\s*\/timesheet:/.test(s.prompt || ''));
  const flag = { date: today, needed };
  updateState(dataDir, (s) => { s.reviewFlag = flag; });
  return flag;
}
