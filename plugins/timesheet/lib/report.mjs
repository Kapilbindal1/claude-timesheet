import { recentErrors } from './paths.mjs';
import { readState, isPaused, readUnmatched } from './store.mjs';
import { allSegments, pendingSegments, isOwnCommand } from './pending.mjs';
import { projectName, resolveProject } from './project.mjs';
import { localDate, formatDate, fmtDuration, unionMs } from './time.mjs';

const LABEL_MAX = 60;
const NONE = 'Not matched to a project';

function label(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '(no prompt text)';
  return t.length > LABEL_MAX ? t.slice(0, LABEL_MAX - 1) + '…' : t;
}

export function buildStatus(dataDir, { now = Date.now(), cwd = process.cwd() } = {}) {
  const { state, segments } = allSegments(dataDir, now);
  const today = localDate(now);
  const here = resolveProject(cwd);
  const lines = [];

  lines.push(!state.tracking
    ? 'Tracking: OFF (run /timesheet:start to turn it on)'
    : isPaused(state, now)
      ? `Tracking: PAUSED ${state.paused.until ? `until ${new Date(state.paused.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '(run /timesheet:start to carry on)'}`
      : here.root && state.ignored.includes(here.root)
        ? `Tracking: ON, but this project (${here.name}) is ignored`
        : `Tracking: ON · this folder: ${here.root ? here.name : 'not a project (work is matched by the files it touches)'}`);
  const last = state.sync.last;
  lines.push(`Timesheets: written at the end and start of each session, at most once an hour${last?.ok ? ` · last written ${fmtDuration(now - last.at)} ago` : ''}`, '');

  const todays = segments.filter((s) => s.date === today && s.end > s.start && !isOwnCommand(s.prompt) && !(s.project && state.ignored.includes(s.project)));
  lines.push(`Today, ${formatDate(today)}`);
  if (!todays.length) {
    lines.push('  No tracked work yet.');
  } else {
    const projects = new Map();
    for (const s of todays) {
      const key = s.project || '';
      if (!projects.has(key)) projects.set(key, { name: s.project ? projectName(s.project) : NONE, ms: 0, sessions: new Map() });
      const p = projects.get(key);
      p.ms += s.end - s.start;
      if (!p.sessions.has(s.session)) p.sessions.set(s.session, { ms: 0, first: '', live: false });
      const x = p.sessions.get(s.session);
      x.ms += s.end - s.start;
      if (!x.first && s.prompt.trim() && !s.prompt.trim().startsWith('/')) x.first = s.prompt;
      x.live ||= s.live;
    }
    const width = Math.max(...[...projects.values()].map((p) => p.name.length), 10);
    for (const p of [...projects.values()].sort((a, b) => b.ms - a.ms)) {
      lines.push(`  ${p.name.padEnd(width)}  ${fmtDuration(p.ms)}`);
      for (const x of [...p.sessions.values()].sort((a, b) => b.ms - a.ms)) lines.push(`    • ${label(x.first)}  (${fmtDuration(x.ms)}${x.live ? ', in progress' : ''})`);
    }
    const total = todays.reduce((sum, s) => sum + (s.end - s.start), 0);
    const wall = unionMs(todays.map((s) => [s.start, s.end]));
    lines.push('', `  Total ${fmtDuration(total)}` + (wall < total - 60000 ? ` · ${fmtDuration(wall)} by the clock (sessions ran side by side)` : ''));
  }

  const pending = pendingSegments(dataDir, now).filter((s) => !isOwnCommand(s.prompt));
  lines.push('');
  if (!pending.length) lines.push('Not yet in a timesheet: nothing, everything finished is written.');
  else {
    const ms = pending.reduce((sum, s) => sum + (s.end - s.start), 0);
    const names = [...new Set(pending.map((s) => (s.project ? projectName(s.project) : NONE)))];
    lines.push(`Not yet in a timesheet: ${fmtDuration(ms)} (${names.join(', ')}). It is written at the next session end or start, or now with /timesheet:standup.`);
  }
  const loose = readUnmatched(dataDir).filter((u) => u.date === today);
  if (loose.length) {
    lines.push(`Left out today (talk that matched no project): ${fmtDuration(loose.reduce((a, u) => a + u.minutes, 0) * 60000)}. If some was project work, add it with /timesheet:add.`);
    for (const u of loose.slice(-5)) lines.push(`    • ${label(u.text)}  (${fmtDuration(u.minutes * 60000)})`);
  }
  if (last && !last.ok && last.reason !== 'busy') lines.push('', `⚠ The last write did not finish (${last.message || last.reason}). It is tried again by itself; nothing is lost.`);
  const problems = recentErrors(dataDir, now - 24 * 3600000).length;
  if (problems) lines.push('', `⚠ ${problems} problem${problems === 1 ? '' : 's'} logged in the last day. Run /timesheet:doctor to see ${problems === 1 ? 'it' : 'them'}.`);
  return lines.join('\n');
}
