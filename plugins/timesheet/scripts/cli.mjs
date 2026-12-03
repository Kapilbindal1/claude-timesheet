import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { resolveDataDir, lockDownDataDir, logError, recentErrors } from '../lib/paths.mjs';
import { listEventDates, readEvents } from '../lib/events.mjs';
import { parseDays, saveDaysOff, describeDays, DEFAULT_DAYS_OFF } from '../lib/days-off.mjs';
import { readLink } from '../lib/google/account.mjs';
import { fmtDuration } from '../lib/time.mjs';
import { updateState } from '../lib/store.mjs';
import { buildStatus } from '../lib/report.mjs';
import { resolveProject } from '../lib/project.mjs';
import { readState } from '../lib/store.mjs';
import { pendingSegments, suggestProjectName } from '../lib/review.mjs';
import { runAuto, nextAutoAt, autoHours, AUTO_MIN_HOURS, AUTO_MAX_HOURS } from '../lib/auto.mjs';
import { inspectStatusline, installStatusline, syncStatuslineFiles, allowOwnTools, ownToolsAllowed, removeFromSettings } from '../lib/user-settings.mjs';

class Usage extends Error {}
const AUTO_PROBLEMS = {
  signin: 'Google sign-in is needed: run /timesheet:login',
  offline: 'Google could not be reached',
  google: 'Google returned an error',
  grouping: 'the work could not be grouped; it is tried again within the hour',
  'review-open': 'a review was open',
  error: 'see the problems below',
};
const IDLE_MIN = 2;
const IDLE_MAX = 60;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data') args.data = argv[++i];
    else args._.push(argv[i]);
  }
  return args;
}

const commands = {
  start(dataDir) {
    lockDownDataDir(dataDir);
    updateState(dataDir, (s) => { s.tracking = true; delete s.paused; });
    return [
      ...statuslineStep(dataDir),
      'Timesheet tracking is ON.',
      'Every Claude Code session on this computer is now tracked, in any project that is not ignored.',
      'It stays on across windows, restarts and days until you run /timesheet:stop.',
      '',
      buildStatus(dataDir),
    ].join('\n');
  },
  off(dataDir) {
    updateState(dataDir, (s) => { s.tracking = false; });
    return 'Timesheet tracking is OFF.';
  },
  pause(dataDir, args) {
    if (!readState(dataDir).tracking) return 'Tracking is off, so there is nothing to pause. Run /timesheet:start to turn it on.';
    const raw = args._.slice(1).join('').toLowerCase();
    const m = /^(\d+(?:\.\d+)?)(m|min|mins|minutes|h|hr|hrs|hours?)?$/.exec(raw);
    if (raw && !m) throw new Usage('Say how long, for example: pause 30m, pause 2h. Or just pause, until you run /timesheet:resume.');
    const mins = m ? Math.round(Number(m[1]) * (/^h/.test(m[2] || '') ? 60 : 1)) : 0;
    if (m && (mins < 1 || mins > 24 * 60)) throw new Usage('A pause can be from 1 minute to 24 hours. Leave the time out to pause until you resume.');
    const until = mins ? Date.now() + mins * 60000 : null;
    updateState(dataDir, (s) => { s.paused = { since: Date.now(), until }; });
    return [
      until ? `Timesheet is paused for ${fmtDuration(mins * 60000)}. Tracking carries on by itself after that.` : 'Timesheet is paused. Run /timesheet:resume to carry on.',
      'Nothing is recorded while it is paused. Work already tracked is kept and is still submitted.',
    ].join('\n');
  },
  resume(dataDir) {
    const state = readState(dataDir);
    if (!state.tracking) return 'Tracking is off. Run /timesheet:start to turn it on.';
    if (!state.paused) return 'Timesheet was not paused; tracking is on.';
    updateState(dataDir, (s) => { delete s.paused; });
    return 'Timesheet is tracking again.';
  },
  ignore(dataDir, args) {
    const p = resolveProject(args._[1] || process.cwd());
    const name = readState(dataDir).renames[p.id] || suggestProjectName(p.name);
    if (readState(dataDir).ignored.includes(p.id)) return `${name} is already ignored. Run /timesheet:unignore here to track it again.`;
    updateState(dataDir, (s) => { s.ignored.push(p.id); });
    return [
      `Ignored: ${name} (${p.id}).`,
      'Work in this project is no longer tracked, on any session on this computer.',
      'Earlier work here that was not submitted is left out of reviews (kept for 30 days in case you change your mind).',
      'Run /timesheet:unignore in this project to track it again.',
    ].join('\n');
  },
  unignore(dataDir, args) {
    const p = resolveProject(args._[1] || process.cwd());
    const name = readState(dataDir).renames[p.id] || suggestProjectName(p.name);
    if (!readState(dataDir).ignored.includes(p.id)) return `${name} is not ignored; it is tracked whenever tracking is on.`;
    updateState(dataDir, (s) => { s.ignored = s.ignored.filter((x) => x !== p.id); });
    const back = pendingSegments(dataDir).filter((s) => s.project === p.id).length;
    return [
      `Tracking ${name} again.`,
      back ? 'Earlier work here that was not submitted will show up in your next /timesheet:submit.' : '',
    ].filter(Boolean).join('\n');
  },
  status(dataDir) {
    return buildStatus(dataDir);
  },
  async auto(dataDir) {
    const r = await runAuto(dataDir);
    return r.ok ? `Automatic submit: ${r.written} row(s) written, ${r.held} held back.` : `Automatic submit did not finish (${r.reason}).`;
  },
  instructions(dataDir, args) {
    const name = args._[1];
    if (!/^[a-z]+$/.test(name || '')) throw new Error('Use: instructions <skill>');
    const text = fs.readFileSync(fileURLToPath(new URL(`../skills/${name}/SKILL.md`, import.meta.url)), 'utf8');
    return text.replace(/\r\n/g, '\n').replace(/^---[\s\S]*?\n---\n/, '').replace(/\$ARGUMENTS/g, '').trim();
  },
  settings(dataDir, args) {
    const [, what, ...rest] = args._;
    const show = () => {
      const s = readState(dataDir).settings;
      return [
        `Idle gap: ${s.idleMinutes} minutes (a pause longer than this between prompts is not counted)`,
        `Automatic submit: ${s.autoHours > 0 ? `every ${s.autoHours} hour${s.autoHours === 1 ? '' : 's'}` : 'off (only /timesheet:submit writes to your sheet)'}`,
        `Days off: ${describeDays(Array.isArray(s.daysOff) ? s.daysOff : DEFAULT_DAYS_OFF)} (always yellow in your sheet)`,
        '',
        'Change with: /timesheet:settings auto 12 (or auto off)   ·   /timesheet:settings idle 15   ·   /timesheet:settings days-off saturday sunday (days-off none = no yellow days)',
      ].join('\n');
    };
    if (!what) return show();
    if (what === 'idle') {
      const n = Number(rest[0]);
      if (!Number.isInteger(n) || n < IDLE_MIN || n > IDLE_MAX) throw new Usage(`The idle gap must be a whole number of minutes from ${IDLE_MIN} to ${IDLE_MAX}.`);
      updateState(dataDir, (s) => { s.settings.idleMinutes = n; });
      return `Idle gap set to ${n} minutes. It applies to work not yet submitted and to everything from now on.\n\n${show()}`;
    }
    if (what === 'days-off' || what === 'daysoff') {
      if (!rest.length) throw new Usage('Say which days, for example: days-off saturday sunday (or: days-off none).');
      let days;
      try { days = parseDays(rest); } catch (err) { throw new Usage(err.message); }
      saveDaysOff(dataDir, days);
      return `Days off saved: ${describeDays(days)}. Sheet colours update at your next submit.\n\n${show()}`;
    }
    if (what === 'auto') {
      const off = /^(off|none|0)$/i.test(rest[0] || '');
      const n = off ? 0 : Number(String(rest[0] || '').replace(/h$/i, ''));
      if (!off && (!Number.isInteger(n) || n < AUTO_MIN_HOURS || n > AUTO_MAX_HOURS)) throw new Usage(`Give a whole number of hours from ${AUTO_MIN_HOURS} to ${AUTO_MAX_HOURS}, or off. For example: auto 12`);
      updateState(dataDir, (s) => {
        s.settings.autoHours = n;
        if (s.auto) s.auto.retryAt = null;
      });
      return `${n ? `Your timesheet is now submitted automatically every ${n} hour${n === 1 ? '' : 's'}.` : 'Automatic submit is off. Run /timesheet:submit to write to your sheet.'}\n\n${show()}`;
    }
    throw new Usage('Use: settings, settings auto <hours|off>, settings idle <minutes>, or settings days-off <days>');
  },
  doctor(dataDir) {
    const now = Date.now();
    const state = readState(dataDir);
    const out = [];
    const line = (ok, text) => out.push(`${ok ? '✓' : '✗'} ${text}`);
    const major = Number(process.versions.node.split('.')[0]);
    line(major >= 18, `Node.js ${process.versions.node}${major >= 18 ? '' : ' (version 18 or later is needed: update Node.js)'}`);
    line(state.tracking, state.tracking ? 'Tracking is on' : 'Tracking is off (run /timesheet:start)');
    const dates = listEventDates(dataDir);
    const last = dates.length ? readEvents(dataDir, dates.slice(-1)).reduce((m, e) => Math.max(m, e.t), 0) : 0;
    if (last) line(true, `Last activity recorded ${fmtDuration(now - last)} ago`);
    else if (state.tracking) out.push('• No activity recorded yet. If you have sent prompts since /timesheet:start, the hooks are not running: restart Claude Code, and check the plugin is enabled in /plugin.');
    try {
      const sl = inspectStatusline(dataDir);
      const file = fs.existsSync(path.join(dataDir, 'bin', 'statusline.mjs'));
      if (sl.kind === 'ours') line(file, file ? 'Status line is installed' : 'Status line points at a missing file (run /timesheet:start to repair it)');
      else line(false, `Status line does not show Timesheet (${sl.kind === 'none' ? 'none is set' : 'another status line is set'}; run /timesheet:start to add it)`);
      line(ownToolsAllowed(), ownToolsAllowed() ? "Timesheet's own tools are allowed" : "Timesheet's own tools are not pre-allowed, so reviews ask for permission on each step (run /timesheet:start to allow them)");
    } catch (err) {
      line(false, err.message);
    }
    const link = readLink(dataDir);
    line(Boolean(link?.email), link?.email ? `Google account linked: ${link.email}` : 'Google is not connected (run /timesheet:login)');
    if (fs.existsSync(path.join(dataDir, 'submit-journal.json'))) line(false, 'An earlier submit was interrupted. Run /timesheet:submit: it checks the sheet first, so nothing is duplicated.');
    if (fs.existsSync(path.join(dataDir, 'review.json'))) out.push('• An unfinished review is saved; /timesheet:submit review continues it.');
    const hours = autoHours(state);
    const ran = state.auto?.last;
    if (!hours) out.push('• Automatic submit is off (turn it on with /timesheet:settings auto 24).');
    else if (!ran) line(true, `Automatic submit is on, every ${hours}h; it has not run yet`);
    else line(ran.ok, `Automatic submit, every ${hours}h: last run ${fmtDuration(now - ran.at)} ago ${ran.ok ? `wrote ${ran.written} row(s)` : `did not finish (${AUTO_PROBLEMS[ran.reason] || ran.reason})`}`);
    const next = nextAutoAt(state);
    if (hours && next) out.push(`    Next run: ${next <= now ? 'on your next prompt' : `in about ${fmtDuration(next - now)}, on the first prompt after that`}`);
    const heldBack = Object.keys(state.parked).length;
    if (heldBack) out.push(`• ${heldBack} piece(s) of work held back as personal or unclear. Run /timesheet:submit to publish or leave them out.`);
    const errs = recentErrors(dataDir, now - 7 * 24 * 3600000);
    if (!errs.length) line(true, 'No problems logged in the last 7 days');
    else {
      line(false, `${errs.length} problem${errs.length === 1 ? '' : 's'} logged in the last 7 days. Latest:`);
      for (const e of errs.slice(-3)) out.push(`    ${new Date(e.at).toLocaleString()} [${e.where}] ${e.message}`);
      out.push(`    Full log: ${path.join(dataDir, 'errors.log')}`);
    }
    return out.join('\n');
  },
  uninstall(dataDir) {
    const pending = pendingSegments(dataDir).filter((s) => !/^\s*\/timesheet:/.test(s.prompt || ''));
    const ms = pending.reduce((a, s) => a + (s.end - s.start), 0);
    const done = removeFromSettings(dataDir);
    updateState(dataDir, (s) => { s.tracking = false; });
    return [
      ...(done.length ? done : ['Settings: nothing of Timesheet was left in your Claude Code settings.']),
      'Tracking is off.',
      '',
      pending.length
        ? `Not submitted yet: ${fmtDuration(ms)} of tracked work on ${new Set(pending.map((s) => s.date)).size} day(s). Removing the plugin deletes it. Run /timesheet:submit first if you want it in your timesheet.`
        : 'All tracked work has been submitted; nothing will be lost.',
      'Timesheets already in your Google Drive stay there.',
      '',
      'To finish, run: /plugin uninstall timesheet@claude-timesheet',
      'Changed your mind? Run /timesheet:start to turn everything back on.',
    ].join('\n');
  },
  statusline(dataDir, args) {
    const mode = args._[1];
    if (mode === 'skip') return 'Kept your current status line. Timesheet will not show there.';
    if (mode !== 'combine' && mode !== 'replace') throw new Error('Use: statusline combine|replace|skip');
    installStatusline(dataDir, mode);
    return mode === 'combine'
      ? 'Status line updated: your current status line now shows "Timesheet active" next to it.'
      : 'Status line updated: it now shows whether Timesheet is active.';
  },
};

function statuslineStep(dataDir) {
  const out = [];
  try {
    const found = inspectStatusline(dataDir);
    if (found.kind === 'ours') syncStatuslineFiles(dataDir);
    else if (found.kind === 'none') {
      installStatusline(dataDir, 'replace');
      out.push('Status line: the bottom of Claude Code now shows whether Timesheet is active.');
    } else {
      installStatusline(dataDir, 'combine');
      out.push('Status line: "● Timesheet active" was added to the end of your existing status line.');
    }
  } catch (err) {
    logError(dataDir, 'statusline', err);
    out.push(`Status line not installed: ${err.message}`);
  }
  try {
    if (allowOwnTools()) out.push('Permissions: Timesheet\'s own tools are allowed, so review and submit run without extra prompts.');
  } catch (err) {
    logError(dataDir, 'permissions', err);
  }
  if (out.length) out.push('');
  return out;
}

const args = parseArgs(process.argv.slice(2));
const name = args._[0];
let dataDir;
try {
  dataDir = resolveDataDir(args.data);
  if (!commands[name]) throw new Error(`Unknown command: ${name || '(none)'}`);
  process.stdout.write(await commands[name](dataDir, args) + '\n');
} catch (err) {
  if (dataDir && !(err instanceof Usage)) logError(dataDir, `cli ${name}`, err);
  process.stdout.write(err instanceof Usage ? `${err.message}\n` : `Timesheet error: ${err.message}\n`);
  process.exitCode = 1;
}
