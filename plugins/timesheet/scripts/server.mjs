import readline from 'node:readline';
import { resolveDataDir, logError } from '../lib/paths.mjs';
import {
  ReviewError, startReview, classifierInput, saveClassification, tableFor, rowDetails, editReview,
} from '../lib/review.mjs';
import { submitReview, recoverEarlierSubmit, segmentsAwaitingConfirmation } from '../lib/submit.mjs';
import { readLink, completeLogin, logout, makeApi, ensureFolder } from '../lib/google/account.mjs';
import { AuthError, startLoopbackLogin, openBrowser } from '../lib/google/oauth.mjs';
import { fmtDuration, formatDate, localDate, shiftDate } from '../lib/time.mjs';
import { parseDays, saveDaysOff, describeDays, saveDayLabels, LABELS } from '../lib/days-off.mjs';
import { readDraft, updateState } from '../lib/store.mjs';
import { settleReview, holdBack } from '../lib/auto.mjs';
import { listEntries, renderEntries, editEntry, addEntry, standup } from '../lib/entries.mjs';

let pendingLogin = null;
const LOGIN_WAIT_MS = 4 * 60 * 1000;

async function googleStatus(d) {
  const link = readLink(d);
  if (!link?.backend || !link.email) return 'Google: not connected. Run /timesheet:login.';
  try {
    const folder = await ensureFolder(d, makeApi(d));
    return `Google: connected as ${link.email}. Timesheets folder: ${folder.url}`;
  } catch (err) {
    if (err.signInNeeded) return `Google: sign-in needed (${err.message})`;
    if (err.offline) return `Google: connected as ${link.email} (offline right now). Timesheets folder: ${link.folderUrl || 'not created yet'}`;
    throw err;
  }
}

const VERSION = '0.3.0';
const FALLBACK_PROTOCOL = '2025-06-18';

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });

const TOOLS = [
  {
    name: 'review_start',
    description: 'Start a timesheet review: collects all work not yet submitted (any day). An unfinished earlier review is continued with its edits kept, unless fresh is true. Call first in /timesheet:submit.',
    inputSchema: {
      type: 'object',
      properties: {
        fresh: { type: 'boolean', description: 'true only when the user asks to start over and throw away their unfinished review edits' },
        from: str('Optional: review only work from this day on (YYYY-MM-DD). Use with to when the user asks for only today, yesterday, one day or a range.'),
        to: str('Optional: review only work up to this day (YYYY-MM-DD).'),
        narrow: { type: 'boolean', description: 'true only after the user agreed to review fewer days than their unfinished review and lose the changes made on the other days' },
      },
    },
    run: async (d, a = {}) => {
      let note = '';
      try {
        const n = await recoverEarlierSubmit(d);
        if (n) note = `Confirmed ${n} row${n === 1 ? '' : 's'} from an earlier submit that had already reached the sheet. `;
      } catch {
        if (segmentsAwaitingConfirmation(d).size) note = 'Some work from an earlier interrupted submit is left out until Google can be reached to check it. ';
      }
      const day = (v, what) => {
        if (v === undefined || v === null || v === '') return null;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new ReviewError(`${what} must be a date like 2026-12-04.`);
        return String(v);
      };
      const from = day(a.from, 'from');
      const to = day(a.to, 'to');
      if (from && to && from > to) throw new ReviewError('from is after to.');
      const r = startReview(d, Date.now(), segmentsAwaitingConfirmation(d), { fresh: a.fresh === true, from, to, narrow: a.narrow === true });
      if (r.blocked) {
        return `${note}Nothing was changed. The user has an unfinished review with changes on other days (${r.days.join(', ')}). Reviewing only the days asked for would lose those changes. Ask the user: continue the whole unfinished review (call review_start with no from/to), or review only these days and lose the other changes (call again with the same from/to and narrow: true).`;
      }
      const rest = r.outside.segments ? ` Work on ${r.outside.days} other day${r.outside.days === 1 ? '' : 's'} is not in this review and stays pending.` : '';
      if (!r.segments) {
        return from || to
          ? `${note}Nothing to submit for those days.${rest}`
          : `${note}Nothing to submit: all tracked work has already been submitted.`;
      }
      note += rest ? `${rest.trim()} ` : '';
      const what = `${r.segments} pieces of work across ${r.projects} project${r.projects === 1 ? '' : 's'} and ${r.days} day${r.days === 1 ? '' : 's'}`;
      if (r.resumed) {
        const next = r.toGroup
          ? `${r.toGroup} new piece${r.toGroup === 1 ? '' : 's'} since then need grouping. Next: run the timesheet:feature-classifier agent, then call review_table.`
          : 'Nothing new to group. Next: call review_table (skip the classifier).';
        return `${note}Continued your unfinished review; your earlier changes are kept (${what}). ${next}`;
      }
      return `${note}Review started: ${what}. Next: run the timesheet:feature-classifier agent, then call review_table.`;
    },
  },
  {
    name: 'classifier_input',
    description: 'For the feature-classifier agent only. Returns one page of work still to group, per project (segment ids, times, truncated prompts, the start of Claude\'s reply, files edited), each project\'s features to continue, and the other projects. Read every page: page 1, then 2, up to pages.',
    inputSchema: { type: 'object', properties: { page: num('Page number, from 1') } },
    run: (d, a = {}) => JSON.stringify(classifierInput(d, Date.now(), { page: a.page })),
  },
  {
    name: 'classifier_save',
    description: 'For the feature-classifier agent only. Saves the grouping of segments into features. Call once per page; each call adds to what is saved.',
    inputSchema: {
      type: 'object',
      required: ['projects'],
      properties: {
        projects: {
          type: 'array',
          items: {
            type: 'object',
            required: ['project', 'features'],
            properties: {
              project: str('Project id from classifier_input'),
              features: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['feature', 'title', 'description', 'confidence', 'segments'],
                  properties: {
                    feature: str('A feature id from recentFeatures to continue that feature, or "new"'),
                    key: str('Optional short label, so partOf of another feature in this call can point at this one'),
                    title: str('At most 8 words, in English'),
                    description: str('1 to 2 sentences on what was done, in English'),
                    confidence: { type: 'string', enum: ['high', 'low'] },
                    segments: { type: 'array', items: { type: 'string' }, description: 'Segment ids in this feature' },
                    belongsTo: str('Optional: id of another project this work clearly belongs to'),
                    partOf: str('Optional, with belongsTo: the feature of that project this work is part of or most related to (a feature id, or a key from this call)'),
                    sameWork: { type: 'boolean', description: 'With partOf: true when it is the same piece of work, not just related' },
                    personal: { type: 'boolean', description: 'true when this is not project work, or it is unclear (personal questions, private errands): the row is held back until the user decides' },
                  },
                },
              },
            },
          },
        },
      },
    },
    run: (d, args) => {
      const r = saveClassification(d, args);
      return `Saved. ${r.accepted} segments grouped.${r.remaining ? ` ${r.remaining} still to group: save the remaining pages (anything left gets a default grouping).` : ''}`;
    },
  },
  {
    name: 'review_table',
    description: 'Returns the review table (Markdown) for the current draft. Show it to the user exactly as returned.',
    inputSchema: { type: 'object', properties: {} },
    run: (d) => tableFor(d),
  },
  {
    name: 'set_days_off',
    description: "Saves the user's usual days off (e.g. Saturday and Sunday; an empty list means they work every day). Days off get their own colour in the sheet. Returns the updated review table if a review is open.",
    inputSchema: { type: 'object', required: ['days'], properties: { days: { type: 'array', items: { type: 'string' }, description: 'Day names, e.g. ["saturday", "sunday"]' } } },
    run: (d, a) => {
      let days;
      try { days = parseDays(a.days); } catch (err) { throw new ReviewError(err.message); }
      saveDaysOff(d, days);
      const note = `Days off saved: ${describeDays(days)}.`;
      return readDraft(d)?.classified ? `${note}\n\n${tableFor(d)}` : note;
    },
  },
  {
    name: 'set_day_labels',
    description: 'Records what days without work were: holiday, leave, or none (just no Claude work; not asked again). Holiday and leave rows are written into the timesheets in their own colour. Also for upcoming holidays. Returns the updated review table if a review is open.',
    inputSchema: {
      type: 'object',
      required: ['days'],
      properties: {
        days: {
          type: 'array',
          items: {
            type: 'object',
            required: ['date', 'kind'],
            properties: {
              date: str('YYYY-MM-DD'),
              kind: { type: 'string', enum: LABELS },
              note: str('Optional short note, e.g. "Christmas" or "sick"'),
            },
          },
        },
      },
    },
    run: (d, a) => {
      const list = (Array.isArray(a.days) ? a.days : []).map((x) => {
        const date = String(x?.date || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ReviewError(`"${date}" is not a date like 2026-12-25.`);
        if (!LABELS.includes(x.kind)) throw new ReviewError(`Kind must be holiday, leave or none.`);
        const note = String(x.note || '').replace(/[<>{}`|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
        return { date, kind: x.kind, note };
      });
      if (!list.length) throw new ReviewError('No days given.');
      saveDayLabels(d, list);
      const note = `Saved: ${list.map((x) => `${x.date} ${x.kind}${x.note ? ` (${x.note})` : ''}`).join(', ')}.`;
      return readDraft(d)?.classified ? `${note}\n\n${tableFor(d)}` : note;
    },
  },
  {
    name: 'review_row',
    description: 'Lists the numbered pieces of work inside one table row, with times and prompts. Use before splitting a row.',
    inputSchema: { type: 'object', required: ['row'], properties: { row: num('Row number from the table') } },
    run: (d, a) => rowDetails(d, Number(a.row)),
  },
  {
    name: 'review_edit',
    description: [
      'Applies edits to the review draft and returns the updated table. Pass one edit ({action, ...}), or several as {edits: [{action, ...}, ...]}: they are applied together as one change (one undo), and if one fails nothing changes. Row numbers always mean the table shown before the call. Actions:',
      'set_time {row, minutes}: logged time for that row.',
      'rename {row, title}: rename the feature.',
      'describe {row, description}: replace the description.',
      'merge {rows}: merge rows into the first one listed (same project only; rows on other days keep their day and share the title).',
      'split {row, groups:[{pieces, title?, description?}]}: split a row by its piece numbers from review_row; the first group keeps the original feature.',
      'move {row, project, new_project?}: move a row to another project. For a project that does not exist yet, first ask the user, then pass new_project: true.',
      'join {rows?}: accept the "Looks like part of another project" suggestions (all, or only these rows). Small work goes into the related feature.',
      'keep_apart {rows?}: reject those suggestions (all, or only these rows).',
      'keep {rows?}: publish held-back rows (rows that look personal or unclear); clears the mark.',
            'scale_day {date, minutes}: set the total logged time of one day; its rows share it by their size, in 15-minute steps.',
      'add {project, date, minutes, title, description?, new_project?}: add work done outside Claude Code (meetings, calls, research). date is YYYY-MM-DD.',
      'rename_project {project, name}: set the project name used as its sheet tab (project = current name; or give row instead).',
      'move_date {row, date}: move a row to another day (date as YYYY-MM-DD), e.g. weekend work to Friday. Time is unchanged.',
      'drop {row}: leave this row out of the submission.',
      'undo: revert the last change (on its own).',
    ].join('\n'),
    inputSchema: {
      type: 'object',
      properties: {
        edits: { type: 'array', items: { type: 'object' }, description: 'Several edits, each {action, ...} with the fields below' },
        action: { type: 'string', enum: ['set_time', 'rename', 'describe', 'merge', 'split', 'move', 'join', 'keep_apart', 'keep', 'scale_day', 'add', 'move_date', 'rename_project', 'drop', 'undo'] },
        row: num('Row number'),
        rows: { type: 'array', items: { type: 'number' }, description: 'For merge (target row first), join, keep_apart and keep' },
        minutes: num('For set_time and add; for scale_day the total for the day'),
        new_project: { type: 'boolean', description: 'For move and add: true only after the user agreed to create a new project' },
        title: str('For rename and add'),
        description: str('For describe and add'),
        project: str('For move: target project name. For rename_project: the project to rename'),
        name: str('For rename_project: the new project name'),
        date: str('For move_date, add, scale_day and keep (parallel sessions): the day, YYYY-MM-DD'),
        groups: {
          type: 'array',
          items: {
            type: 'object',
            required: ['pieces'],
            properties: {
              pieces: { type: 'array', items: { type: 'number' } },
              title: str('Title for this part'),
              description: str('Description for this part'),
            },
          },
        },
      },
    },
    run: (d, a) => editReview(d, a),
  },
  {
    name: 'review_submit',
    description: 'Writes the rows to the month\'s timesheet in Google Sheets (one file per month, with a Summary and a tab per project) and returns what was written and the links. With direct: true (a plain /timesheet:submit) it decides everything itself and submits; if rows are held back because they look personal or unclear, it submits nothing and lists them, so the user can say whether to publish them. Without direct (after a review table) call it only when the user has confirmed.',
    inputSchema: { type: 'object', properties: { direct: { type: 'boolean', description: 'true for a plain /timesheet:submit with no review table' }, hold: { type: 'boolean', description: 'with direct: rows that look personal or unclear are kept back for a later /timesheet:submit instead of stopping the submit (used by /timesheet:standup)' } } },
    run: async (d, a = {}) => {
      try {
        if (a.direct === true && a.hold === true) {
          const held = holdBack(d);
          if (!Object.keys(readDraft(d).segments).length) return `Nothing new to submit.${held.length ? ` ${held.length} row(s) stay held back.` : ''}`;
        } else if (a.direct === true) {
          const held = settleReview(d).filter((r) => r.personal);
          if (held.length) {
            const list = held.map((r) => `- row ${r.n}: ${r.title} (${r.projectName}, ${formatDate(r.date)}, ${fmtDuration(r.logMinutes * 60000)}): ${r.description || 'no description'}`).join('\n');
            return `Nothing submitted yet. ${held.length === 1 ? 'This row was' : 'These rows were'} held back because ${held.length === 1 ? 'it looks' : 'they look'} personal or unclear:\n${list}\nAsk the user, in one short question, whether to publish ${held.length === 1 ? 'it' : 'them'} to the timesheet or leave ${held.length === 1 ? 'it' : 'them'} out. Then call review_edit (keep for rows to publish, drop for rows to leave out, in one edits list) and call review_submit with direct: true again.`;
          }
        }
        const r = await submitReview(d);
        const rows = (n) => `${n} row${n === 1 ? '' : 's'}`;
        if (r.failure) {
          return `Wrote ${rows(r.written)} of ${r.total}, then Google failed: ${r.failure.message}\nThe rest stay pending; run /timesheet:submit again to retry. Timesheets folder: ${r.url}`;
        }
        const list = r.files.map((f) => `- ${f.name}: ${f.url}`).join('\n');
        const what = r.rows.length
          ? `\n\n| Date | Project | Feature | Log |\n|---|---|---|---|\n${r.rows.map((x) => `| ${formatDate(x.date)} | ${x.project} | ${String(x.title).replace(/\|/g, '/')} | ${fmtDuration(x.minutes * 60000)} |`).join('\n')}\n`
          : '';
        return `Submitted ${rows(r.written)} (${fmtDuration(r.hours * 3600000)} logged).${what}\n${list}\nAll timesheets: ${r.url}`;
      } catch (err) {
        if (err instanceof AuthError) {
          const pre = err.pendingConfirmation ? 'Rows may have been written, but Google could not be reached to confirm it. They will be checked on the next submit, so nothing will be duplicated. ' : 'Nothing was submitted and all entries stay pending. ';
          throw new ReviewError(pre + err.message);
        }
        throw err;
      }
    },
  },
  {
    name: 'entries_list',
    description: 'Lists entries already in the Google Sheets timesheet for some days (default: the last 7 days), with their entry ids. Use before entry_edit, to find the entry the user means.',
    inputSchema: { type: 'object', properties: { from: str('First day, YYYY-MM-DD'), to: str('Last day, YYYY-MM-DD') } },
    run: async (d, a = {}) => {
      const today = localDate(Date.now());
      const ok = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
      const to = ok(a.to) ? a.to : today;
      const from = ok(a.from) ? a.from : shiftDate(to, -6);
      if (from > to) throw new ReviewError('from is after to.');
      try {
        return renderEntries(await listEntries(d, { from, to }));
      } catch (err) {
        if (err instanceof AuthError) throw new ReviewError(err.message);
        throw err;
      }
    },
  },
  {
    name: 'entry_edit',
    description: 'Changes one entry already in the Google Sheets timesheet: its logged time, title or description, or removes it. entry is the id from entries_list. Only that row is touched.',
    inputSchema: {
      type: 'object',
      required: ['entry'],
      properties: {
        entry: str('Entry id from entries_list'),
        minutes: num('New logged time in minutes'),
        title: str('New title'),
        description: str('New description'),
        remove: { type: 'boolean', description: 'true to remove the entry from the timesheet' },
      },
    },
    run: async (d, a) => {
      try {
        return await editEntry(d, a);
      } catch (err) {
        if (err instanceof AuthError) throw new ReviewError(err.message);
        throw err;
      }
    },
  },
  {
    name: 'entry_add',
    description: 'Adds work done outside Claude Code (a meeting, a call, a code review) straight to the Google Sheets timesheet.',
    inputSchema: {
      type: 'object',
      required: ['project', 'minutes', 'title'],
      properties: {
        project: str('Project name as in the timesheet'),
        date: str('Day, YYYY-MM-DD (default today)'),
        minutes: num('Time in minutes'),
        title: str('Short title, at most 8 words'),
        description: str('Optional: one sentence on what it was'),
        new_project: { type: 'boolean', description: 'true only when the user clearly named a project that is not in the timesheet yet' },
      },
    },
    run: async (d, a) => {
      try {
        return await addEntry(d, a);
      } catch (err) {
        if (err instanceof AuthError) throw new ReviewError(err.message);
        throw err;
      }
    },
  },
  {
    name: 'standup',
    description: 'Returns standup notes from the Google Sheets timesheet: what was done on the last working day before today, and today so far. Pass date for one specific day.',
    inputSchema: { type: 'object', properties: { date: str('Optional: one day, YYYY-MM-DD') } },
    run: async (d, a = {}) => {
      try {
        return await standup(d, { date: /^\d{4}-\d{2}-\d{2}$/.test(String(a.date || '')) ? a.date : null });
      } catch (err) {
        if (err instanceof AuthError) throw new ReviewError(err.message);
        throw err;
      }
    },
  },
  {
    name: 'tracking_off',
    description: 'Turns timesheet tracking off on this computer (used by /timesheet:stop after the review).',
    inputSchema: { type: 'object', properties: {} },
    run: (d) => {
      updateState(d, (s) => { s.tracking = false; });
      return 'Timesheet tracking is OFF.';
    },
  },
  {
    name: 'google_status',
    description: 'Whether Google is connected, and the timesheet link.',
    inputSchema: { type: 'object', properties: {} },
    run: (d) => googleStatus(d),
  },
  {
    name: 'google_login_begin',
    description: 'Starts Google sign-in: opens the browser and returns the sign-in link. Then call google_login_wait.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      if (pendingLogin) pendingLogin.cancel();
      pendingLogin = await startLoopbackLogin({ timeoutMs: LOGIN_WAIT_MS + 30000 });
      const opened = openBrowser(pendingLogin.url);
      return `${opened ? 'A browser window opened for Google sign-in.' : "Couldn't open a browser."} If it didn't appear, open this link:\n${pendingLogin.url}`;
    },
  },
  {
    name: 'google_login_wait',
    description: 'Waits (up to 4 minutes) for the user to finish Google sign-in in the browser, then finds or creates their Timesheets folder in Google Drive.',
    inputSchema: { type: 'object', properties: {} },
    run: async (d) => {
      if (!pendingLogin) throw new ReviewError('No sign-in in progress. Call google_login_begin first.');
      const login = pendingLogin;
      try {
        const tokens = await login.result;
        const r = await completeLogin(d, tokens);
        return `Signed in to Google as ${r.user.email}. Your Timesheets folder: ${r.url} (one timesheet per month, with a Summary and a tab per project).`;
      } catch (err) {
        if (err instanceof AuthError) throw new ReviewError(err.message);
        throw err;
      } finally {
        if (pendingLogin === login) pendingLogin = null;
      }
    },
  },
  {
    name: 'google_logout',
    description: 'Disconnects Google from this computer. Tracked work is kept.',
    inputSchema: { type: 'object', properties: {} },
    run: async (d) => {
      const link = await logout(d);
      return link?.email ? `Signed out of Google (${link.email}). Your tracked work is kept on this computer.` : 'Google was not connected.';
    },
  },
];

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

let dataDir = null;
const argIndex = process.argv.indexOf('--data');
try { dataDir = resolveDataDir((process.env.TIMESHEET_AUTO && process.env.TIMESHEET_DATA) || (argIndex > 0 ? process.argv[argIndex + 1] : undefined)); } catch {}

async function callTool(id, params) {
  const tool = TOOLS.find((t) => t.name === params?.name);
  if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
  try {
    if (!dataDir) throw new ReviewError('Timesheet data folder is not available. Reinstall the plugin.');
    const text = await tool.run(dataDir, params.arguments || {});
    reply(id, { content: [{ type: 'text', text }] });
  } catch (err) {
    const known = err instanceof ReviewError;
    if (!known && dataDir) logError(dataDir, `tool ${tool.name}`, err);
    reply(id, { content: [{ type: 'text', text: known ? err.message : `Timesheet error: ${err.message}` }], isError: true });
  }
}

function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: params?.protocolVersion || FALLBACK_PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'timesheet', version: VERSION },
      });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call':
      return callTool(id, params);
    default:
      if (isRequest) fail(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return fail(null, -32700, 'Parse error'); }
  Promise.resolve().then(() => handle(msg)).catch((err) => {
    if (dataDir) logError(dataDir, 'server', err);
    if (msg.id !== undefined) fail(msg.id, -32603, 'Internal error');
  });
});
rl.on('close', () => process.exit(0));
