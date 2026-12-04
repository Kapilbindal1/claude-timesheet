import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveDataDir, lockDownDataDir, ensurePrivateDir, logError, recentErrors } from '../lib/paths.mjs';
import { listEventDates, readEvents } from '../lib/events.mjs';
import { fmtDuration, localDate, shiftDate } from '../lib/time.mjs';
import { readState, updateState } from '../lib/store.mjs';
import { buildStatus } from '../lib/report.mjs';
import { resolveProject } from '../lib/project.mjs';
import { pendingSegments, isOwnCommand } from '../lib/pending.mjs';
import { runSync, syncRunning } from '../lib/sync.mjs';
import { EntryError, listRows, renderRows, addRow, editRow, standup, exportData, allProjects } from '../lib/entries.mjs';
import { exportFile } from '../lib/sheet-file.mjs';
import { discoverProjects } from '../lib/discover.mjs';
import { dropOldSignIn } from '../lib/old-signin.mjs';
import { inspectStatusline, installStatusline, syncStatuslineFiles, dropOldToolsRule, removeFromSettings } from '../lib/user-settings.mjs';

class Usage extends Error {}
const IDLE_MIN = 2;
const IDLE_MAX = 60;
const FLAGS = new Set(['auto', 'remove', 'keep', 'undo', 'forget']);

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)$/.exec(argv[i]);
    if (!m) args._.push(argv[i]);
    else if (FLAGS.has(m[1])) args[m[1]] = true;
    else args[m[1]] = argv[++i];
  }
  return args;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Brings every project's sheet up to date now. Waits for a background run that is in progress.
async function syncNow(dataDir) {
  for (let i = 0; i < 60 && syncRunning(dataDir); i++) await sleep(2000);
  return runSync(dataDir, { timeoutMs: 4 * 60000 });
}

function syncLine(r) {
  if (r.ok && !r.rows) return r.unmatched ? 'Timesheets are up to date (the new talk matched no project).' : 'Timesheets are up to date.';
  if (r.ok) return `Timesheets updated: ${r.rows} entr${r.rows === 1 ? 'y' : 'ies'} written (${fmtDuration(r.minutes * 60000)}) in ${r.projects.join(', ')}.`;
  if (r.reason === 'busy') return 'Another update is still running; the timesheets may be a few minutes behind.';
  return `The timesheets could not be brought up to date just now (${r.message || r.reason}). Nothing is lost: it is tried again by itself.${r.rows ? ` ${r.rows} entries were written.` : ''}`;
}

const dayArg = (v, what) => {
  if (v === undefined) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new Usage(`${what} must be a date like 2026-12-04.`);
  return String(v);
};

const OLD_SIGN_IN = 'Google sign-in from the earlier version was removed from this computer; it is no longer used. To also remove the app from your Google account: myaccount.google.com/permissions';

// Projects whose .timesheet folder is on this computer but that the plugin no longer knows about
// (after a reinstall). A failure here never stops the command.
function found(dataDir, deep = true) {
  try { return discoverProjects(dataDir, { cwd: process.cwd(), deep }); } catch (err) { logError(dataDir, 'discover', err); return []; }
}

const commands = {
  start(dataDir) {
    lockDownDataDir(dataDir);
    const was = readState(dataDir);
    updateState(dataDir, (s) => { s.tracking = true; delete s.paused; });
    const hadSignIn = dropOldSignIn(dataDir);
    const back = found(dataDir);
    return [
      ...statuslineStep(dataDir),
      ...(back.length ? [`Found timesheets from before in: ${back.join(', ')}.`, ''] : []),
      ...(hadSignIn ? [OLD_SIGN_IN, ''] : []),
      was.tracking && was.paused ? 'Timesheet is tracking again.' : 'Timesheet tracking is ON.',
      'Every Claude Code session on this computer is tracked. Work is matched to a project by the files it touches,',
      'and each project gets its own timesheet in a .timesheet folder inside it (kept out of git).',
      'It stays on across windows, restarts and days until you run /timesheet:stop.',
      '',
      buildStatus(dataDir),
    ].join('\n');
  },
  async stop(dataDir) {
    const r = await syncNow(dataDir);
    updateState(dataDir, (s) => { s.tracking = false; delete s.paused; });
    return `${syncLine(r)}\nTimesheet tracking is OFF. Run /timesheet:start to turn it back on.`;
  },
  off(dataDir) {
    updateState(dataDir, (s) => { s.tracking = false; delete s.paused; });
    return 'Timesheet tracking is OFF.';
  },
  pause(dataDir, args) {
    if (!readState(dataDir).tracking) return 'Tracking is off, so there is nothing to pause. Run /timesheet:start to turn it on.';
    const raw = args._.slice(1).join('').toLowerCase();
    const m = /^(\d+(?:\.\d+)?)(m|min|mins|minutes|h|hr|hrs|hours?)?$/.exec(raw);
    if (raw && !m) throw new Usage('Say how long, for example: pause 30m, pause 2h. Or just pause, until you run /timesheet:start.');
    const mins = m ? Math.round(Number(m[1]) * (/^h/.test(m[2] || '') ? 60 : 1)) : 0;
    if (m && (mins < 1 || mins > 24 * 60)) throw new Usage('A pause can be from 1 minute to 24 hours. Leave the time out to pause until you start again.');
    const until = mins ? Date.now() + mins * 60000 : null;
    updateState(dataDir, (s) => { s.paused = { since: Date.now(), until }; });
    return [
      until ? `Timesheet is paused for ${fmtDuration(mins * 60000)}. Tracking carries on by itself after that.` : 'Timesheet is paused. Run /timesheet:start to carry on.',
      'Nothing is recorded while it is paused. Work already tracked is kept and still goes into the timesheets.',
    ].join('\n');
  },
  ignore(dataDir, args) {
    const p = resolveProject(process.cwd());
    if (!p.root) return 'This folder is not a project, so there is nothing to ignore here. Run this inside the project folder.';
    const ignored = readState(dataDir).ignored.includes(p.root);
    if (args.undo || args._.slice(1).join(' ').trim().toLowerCase() === 'undo') {
      if (!ignored) return `${p.name} is not ignored; it is tracked whenever tracking is on.`;
      updateState(dataDir, (s) => { s.ignored = s.ignored.filter((x) => x !== p.root); });
      return `Tracking ${p.name} again.`;
    }
    if (ignored) return `${p.name} is already ignored. Run /timesheet:ignore undo here to track it again.`;
    updateState(dataDir, (s) => { s.ignored.push(p.root); });
    return [
      `Ignored: ${p.name} (${p.root}).`,
      'Work on files in this project is no longer recorded, from any session on this computer.',
      'Run /timesheet:ignore undo in this project to track it again.',
    ].join('\n');
  },
  status(dataDir) {
    return buildStatus(dataDir);
  },
  async sync(dataDir, args) {
    return syncLine(args.auto ? await runSync(dataDir, { auto: true }) : await syncNow(dataDir));
  },
  async standup(dataDir, args) {
    found(dataDir, false);
    const r = await syncNow(dataDir);
    const text = standup(dataDir, { date: dayArg(args._[1], 'The day') });
    return r.ok ? text : `${text}\n\n${syncLine(r)}`;
  },
  entries(dataDir, args) {
    const today = localDate(Date.now());
    const to = dayArg(args.to, 'to') || today;
    const from = dayArg(args.from, 'from') || shiftDate(to, -6);
    if (from > to) throw new Usage('from is after to.');
    return renderRows(listRows(dataDir, { from, to }));
  },
  add(dataDir, args) {
    return addRow(dataDir, args);
  },
  edit(dataDir, args) {
    return editRow(dataDir, args);
  },
  // Brings every timesheet up to date, then writes the month as one spreadsheet file in the
  // finalized design. Prints what Claude needs to upload it; the file itself never passes
  // through the conversation.
  async export(dataDir, args) {
    found(dataDir);
    const r = await syncNow(dataDir);
    const now = new Date();
    const month = args._[1] || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const data = exportData(dataDir, month, { skip: String(args.skip || '').split(',').filter(Boolean) });
    const { sheets, totalColumn, ...summary } = data;
    let upload = null;
    if (data.fileName && data.projects.length) {
      const dir = path.join(dataDir, 'exports');
      ensurePrivateDir(dir);
      const file = path.join(dir, `${data.fileName}.xlsx`);
      const bytes = exportFile(data);
      fs.writeFileSync(file, bytes, { mode: 0o600 });
      upload = {
        title: data.fileName,
        contentMimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        base64Content: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}:${file.split(path.sep).join('/')}`,
        file,
      };
    }
    return JSON.stringify({ upToDate: r.ok, ...(r.ok ? {} : { note: syncLine(r) }), ...summary, upload });
  },
  // Remembers a Google Sheets file the export created, so later exports update that file and
  // never have to look at any other file in the user's Drive.
  exported(dataDir, args) {
    const month = String(args._[1] || '');
    const id = String(args.id || '').trim();
    const title = String(args.title || '').trim().slice(0, 200);
    if (!/^\d{4}-\d{2}$/.test(month) || !/^[\w-]{10,}$/.test(id) || !title) throw new Usage('Use: exported YYYY-MM --id <spreadsheet id> --title <title> [--forget]');
    const url = `https://docs.google.com/spreadsheets/d/${id}/edit`;
    updateState(dataDir, (s) => {
      s.exports = (s.exports || []).filter((f) => f.id !== id);
      if (!args.forget) s.exports.push({ month, title, id, url, at: Date.now() });
    });
    return args.forget ? 'Forgotten.' : 'Saved.';
  },
  name(dataDir, args) {
    const name = args._.slice(1).join(' ').replace(/[<>{}`|[\]*?:/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) return readState(dataDir).exportName ? `Name on exported timesheets: ${readState(dataDir).exportName}` : 'No name saved yet.';
    updateState(dataDir, (s) => { s.exportName = name; });
    return `Saved. Exported timesheets are named "Timesheet - <Month Year> - ${name}".`;
  },
  idle(dataDir, args) {
    const n = Number(args._[1]);
    if (!Number.isInteger(n) || n < IDLE_MIN || n > IDLE_MAX) throw new Usage(`The idle gap must be a whole number of minutes from ${IDLE_MIN} to ${IDLE_MAX}.`);
    updateState(dataDir, (s) => { s.settings.idleMinutes = n; });
    return `Idle gap set to ${n} minutes. It applies to work not yet written and to everything from now on.`;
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
    } catch (err) {
      line(false, err.message);
    }
    const bin = process.env.TIMESHEET_CLAUDE_BIN || 'claude';
    const found = spawnSync(bin, ['--version'], { encoding: 'utf8', shell: process.platform === 'win32', timeout: 15000, windowsHide: true });
    line(found.status === 0, found.status === 0 ? `Claude Code can be started in the background (${String(found.stdout).trim()})` : `The "${bin}" command was not found, so work cannot be grouped into entries. Make sure Claude Code is on your PATH.`);
    const ran = state.sync.last;
    if (!ran) out.push('• Nothing has been written to a timesheet yet. It happens at the end and start of each session.');
    else line(ran.ok, `Last write ${fmtDuration(now - ran.at)} ago ${ran.ok ? `wrote ${ran.rows} entr${ran.rows === 1 ? 'y' : 'ies'}` : `did not finish (${ran.message || ran.reason}); it is tried again by itself`}`);
    if (fs.existsSync(path.join(dataDir, 'sync-journal.json'))) out.push('• A write was interrupted. It is finished at the next run; nothing is duplicated.');
    const pending = pendingSegments(dataDir, now).filter((s) => !isOwnCommand(s.prompt));
    if (pending.length) out.push(`• ${fmtDuration(pending.reduce((a, s) => a + (s.end - s.start), 0))} of work is not in a timesheet yet.`);
    const projects = allProjects(dataDir);
    out.push(`• Projects with a timesheet: ${projects.length ? projects.map((p) => p.name).join(', ') : 'none yet'}`);
    out.push(`• Idle gap: ${state.settings.idleMinutes} minutes (a longer pause between prompts is not counted). Change it with /timesheet:doctor idle 15`);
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
    const pending = pendingSegments(dataDir).filter((s) => !isOwnCommand(s.prompt));
    const ms = pending.reduce((a, s) => a + (s.end - s.start), 0);
    const done = removeFromSettings(dataDir);
    updateState(dataDir, (s) => { s.tracking = false; });
    const hadSignIn = dropOldSignIn(dataDir);
    return [
      ...(done.length ? done : ['Settings: nothing of Timesheet was left in your Claude Code settings.']),
      ...(hadSignIn ? [OLD_SIGN_IN] : []),
      'Tracking is off.',
      '',
      pending.length
        ? `Not in a timesheet yet: ${fmtDuration(ms)} of tracked work. Removing the plugin deletes it. Run /timesheet:standup first if you want it written.`
        : 'All tracked work is in your timesheets; nothing will be lost.',
      'The .timesheet folders inside your projects stay where they are.',
      '',
      'To finish, run: /plugin uninstall timesheet@claude-timesheet',
      'Changed your mind? Run /timesheet:start to turn everything back on.',
    ].join('\n');
  },
  statusline(dataDir, args) {
    const mode = args._[1];
    if (mode !== 'combine' && mode !== 'replace') throw new Error('Use: statusline combine|replace');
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
    dropOldToolsRule();
  } catch (err) {
    logError(dataDir, 'statusline', err);
    out.push(`Status line not installed: ${err.message}`);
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
  const known = err instanceof Usage || err instanceof EntryError;
  if (dataDir && !known) logError(dataDir, `cli ${name}`, err);
  process.stdout.write(known ? `${err.message}\n` : `Timesheet error: ${err.message}\n`);
  process.exitCode = 1;
}
