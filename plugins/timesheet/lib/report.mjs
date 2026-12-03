import { recentErrors } from './paths.mjs';
import { readState, isPaused } from './store.mjs';
import { pendingSegments, projectAliases, resolveAlias } from './review.mjs';
import { readLink } from './google/account.mjs';
import { listEventDates, readEvents } from './events.mjs';
import { deriveBlocks, duration } from './blocks.mjs';
import { resolveProject } from './project.mjs';
import { localDate, formatDate, fmtDuration, unionMs } from './time.mjs';

const LABEL_MAX = 60;

function label(prompts) {
  const pick = prompts.find((p) => p.text.trim() && !p.text.trim().startsWith('/')) || prompts[0];
  const text = (pick?.text || '').replace(/\s+/g, ' ').trim();
  if (!text) return '(no prompt text)';
  return text.length > LABEL_MAX ? text.slice(0, LABEL_MAX - 1) + '…' : text;
}

export function loadBlocks(dataDir, now = Date.now()) {
  const state = readState(dataDir);
  const events = readEvents(dataDir, listEventDates(dataDir));
  const blocks = deriveBlocks(events, { idleMs: state.settings.idleMinutes * 60000, now })
    .filter((b) => duration(b) > 0);
  const aliases = projectAliases(state, events);
  for (const b of blocks) {
    b.project = resolveAlias(aliases, b.project);
    b.name = state.renames[b.project] || b.name || b.project;
  }
  return { state, blocks };
}

export function pendingGroups(segments) {
  const groups = new Map();
  for (const b of segments) {
    if (/^\s*\/timesheet:/.test(b.prompt || '')) continue;
    const key = `${b.date}\u0000${b.project}`;
    if (!groups.has(key)) groups.set(key, { date: b.date, project: b.project, name: b.name, ms: 0 });
    groups.get(key).ms += b.end - b.start;
  }
  return [...groups.values()].sort((a, b) => a.date.localeCompare(b.date) || b.ms - a.ms);
}

export function buildStatus(dataDir, { now = Date.now(), cwd = process.cwd() } = {}) {
  const { state, blocks } = loadBlocks(dataDir, now);
  const today = localDate(now);
  const here = resolveProject(cwd);
  const hereName = state.renames[here.id] || here.name;
  const lines = [];

  const trackingLine = !state.tracking
    ? 'Tracking: OFF (run /timesheet:start to turn it on)'
    : isPaused(state, now)
      ? `Tracking: PAUSED ${state.paused.until ? `until ${new Date(state.paused.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '(run /timesheet:resume to carry on)'}`
    : state.ignored.includes(here.id)
      ? `Tracking: ON, but this project (${hereName}) is ignored`
      : `Tracking: ON · this project: ${hereName}`;
  const link = readLink(dataDir);
  const hours = Number(state.settings.autoHours) > 0 ? Number(state.settings.autoHours) : 0;
  const next = hours && state.auto?.since ? (state.auto.retryAt || state.auto.since + hours * 3600000) : null;
  const last = state.auto?.last;
  const auto = !hours
    ? 'Automatic submit: off (run /timesheet:submit to write to your sheet)'
    : `Automatic submit: every ${hours}h`
      + (last?.ok ? ` · last ${fmtDuration(now - last.at)} ago` : '')
      + (next ? ` · next ${next <= now ? 'on your next prompt' : `in about ${fmtDuration(next - now)}`}` : '');
  lines.push(trackingLine, link?.email ? `Google: connected as ${link.email}` : 'Google: not connected (run /timesheet:login)', auto, '');

  const todays = blocks.filter((b) => b.date === today);
  lines.push(`Today, ${formatDate(today)}`);
  if (!todays.length) {
    lines.push('  No tracked work yet.');
  } else {
    const projects = new Map();
    for (const b of todays) {
      if (!projects.has(b.project)) projects.set(b.project, { name: b.name, ms: 0, sessions: new Map() });
      const p = projects.get(b.project);
      p.ms += duration(b);
      if (!p.sessions.has(b.session)) p.sessions.set(b.session, { ms: 0, prompts: [], live: false });
      const s = p.sessions.get(b.session);
      s.ms += duration(b);
      s.prompts.push(...b.prompts);
      s.live ||= b.live;
    }
    const width = Math.max(...[...projects.values()].map((p) => p.name.length), 10);
    for (const p of [...projects.values()].sort((a, b) => b.ms - a.ms)) {
      lines.push(`  ${p.name.padEnd(width)}  ${fmtDuration(p.ms)}`);
      for (const s of [...p.sessions.values()].sort((a, b) => b.ms - a.ms)) {
        lines.push(`    • ${label(s.prompts)}  (${fmtDuration(s.ms)}${s.live ? ', in progress' : ''})`);
      }
    }
    const total = todays.reduce((sum, b) => sum + duration(b), 0);
    const wall = unionMs(todays.map((b) => [b.start, b.end]));
    lines.push('', `  Total ${fmtDuration(total)}` + (wall < total ? ` · wall-clock ${fmtDuration(wall)} (parallel sessions)` : ''));
    lines.push('  Features are provisional until the work is submitted.');
  }

  const pending = pendingGroups(pendingSegments(dataDir, now));
  lines.push('');
  if (!pending.length) {
    lines.push('Pending: nothing waiting to be submitted.');
  } else {
    const ms = pending.reduce((sum, g) => sum + g.ms, 0);
    const days = new Set(pending.map((g) => g.date)).size;
    lines.push(`Pending: ${pending.length} project-day${pending.length === 1 ? '' : 's'} not yet submitted (${fmtDuration(ms)} across ${days} day${days === 1 ? '' : 's'})`);
    const earlier = pending.filter((g) => g.date !== today);
    for (const g of earlier) lines.push(`  ${formatDate(g.date)}  ${g.name}  ${fmtDuration(g.ms)}`);
  }
  const heldBack = Object.keys(state.parked).length;
  if (heldBack) lines.push(`Held back: ${heldBack} piece${heldBack === 1 ? '' : 's'} of work that look${heldBack === 1 ? 's' : ''} personal or unclear. Run /timesheet:submit to publish or leave ${heldBack === 1 ? 'it' : 'them'} out.`);
  const problems = recentErrors(dataDir, now - 24 * 3600000).length;
  if (problems) lines.push('', `⚠ ${problems} problem${problems === 1 ? '' : 's'} logged in the last day. Run /timesheet:doctor to see ${problems === 1 ? 'it' : 'them'}.`);
  return lines.join('\n');
}
