import readline from 'node:readline';
import { resolveDataDir, logError } from '../lib/paths.mjs';
import {
  ReviewError, startReview, classifierInput, saveClassification, tableFor, rowDetails, editReview,
} from '../lib/review.mjs';
import { submitReview, recoverEarlierSubmit, segmentsAwaitingConfirmation } from '../lib/submit.mjs';
import { readLink, completeLogin, logout, makeApi, ensureFolder } from '../lib/google/account.mjs';
import { AuthError, startLoopbackLogin, openBrowser } from '../lib/google/oauth.mjs';
import { fmtDuration } from '../lib/time.mjs';
import { parseDays, saveDaysOff, describeDays, saveDayLabels, LABELS } from '../lib/days-off.mjs';
import { readDraft, updateState } from '../lib/store.mjs';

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

const VERSION = '0.1.0';
const FALLBACK_PROTOCOL = '2025-06-18';

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });

const TOOLS = [
  {
    name: 'review_start',
    description: 'Start a timesheet review: collects all work not yet submitted (any day) into a fresh draft. Returns how much there is. Call first in /timesheet:submit.',
    inputSchema: { type: 'object', properties: {} },
    run: async (d) => {
      let note = '';
      try {
        const n = await recoverEarlierSubmit(d);
        if (n) note = `Confirmed ${n} row${n === 1 ? '' : 's'} from an earlier submit that had already reached the sheet. `;
      } catch {
        if (segmentsAwaitingConfirmation(d).size) note = 'Some work from an earlier interrupted submit is left out until Google can be reached to check it. ';
      }
      const r = startReview(d, Date.now(), segmentsAwaitingConfirmation(d));
      if (!r.segments) return `${note}Nothing to submit: all tracked work has already been submitted.`;
      if (!r.segments) return 'Nothing to submit: all tracked work has already been submitted.';
      return `${note}Review started: ${r.segments} pieces of work across ${r.projects} project${r.projects === 1 ? '' : 's'} and ${r.days} day${r.days === 1 ? '' : 's'}. Next: run the timesheet:feature-classifier agent, then call review_table.`;
    },
  },
  {
    name: 'classifier_input',
    description: 'For the feature-classifier agent only. Returns the pending work per project (segment ids, times, truncated prompts) and recent features to continue.',
    inputSchema: { type: 'object', properties: {} },
    run: (d) => JSON.stringify(classifierInput(d)),
  },
  {
    name: 'classifier_save',
    description: 'For the feature-classifier agent only. Saves the grouping of segments into features.',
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
                    feature: str('An id from recentFeatures to continue that feature, or "new"'),
                    title: str('At most 8 words'),
                    description: str('1 to 2 sentences on what was done'),
                    confidence: { type: 'string', enum: ['high', 'low'] },
                    segments: { type: 'array', items: { type: 'string' }, description: 'Segment ids in this feature' },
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
      return `Saved. ${r.accepted} segments grouped${r.fallback ? `, ${r.fallback} left ungrouped and given a default grouping` : ''}.`;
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
      'Applies one edit to the review draft and returns the updated table. Actions:',
      'set_time {row, minutes}: logged time for that row.',
      'rename {row, title}: rename the feature.',
      'describe {row, description}: replace the description.',
      'merge {rows}: merge rows into the first one listed (same project only).',
      'split {row, groups:[{pieces, title?, description?}]}: split a row by its piece numbers from review_row; the first group keeps the original feature.',
      'move {row, project, new_project?}: move a row to another project. For a project that does not exist yet, first ask the user, then pass new_project: true.',
      'add {project, date, minutes, title, description?, new_project?}: add work done outside Claude Code (meetings, calls, research). date is YYYY-MM-DD.',
      'rename_project {project, name}: set the project name used as its sheet tab (project = current name; or give row instead).',
      'move_date {row, date}: move a row to another day (date as YYYY-MM-DD), e.g. weekend work to Friday. Time is unchanged.',
      'drop {row}: leave this row out of the submission.',
      'undo: revert the last edit.',
    ].join('\n'),
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['set_time', 'rename', 'describe', 'merge', 'split', 'move', 'add', 'move_date', 'rename_project', 'drop', 'undo'] },
        row: num('Row number'),
        rows: { type: 'array', items: { type: 'number' }, description: 'For merge: target row first' },
        minutes: num('For set_time and add'),
        new_project: { type: 'boolean', description: 'For move and add: true only after the user agreed to create a new project' },
        title: str('For rename and add'),
        description: str('For describe and add'),
        project: str('For move: target project name. For rename_project: the project to rename'),
        name: str('For rename_project: the new project name'),
        date: str('For move_date and add: the day, YYYY-MM-DD'),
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
    description: 'Writes the reviewed rows to the month\'s timesheet in Google Sheets (one file per month, with a Summary and a tab per project). Call only after the user has confirmed. Returns the result and the links.',
    inputSchema: { type: 'object', properties: {} },
    run: async (d) => {
      try {
        const r = await submitReview(d);
        const rows = (n) => `${n} row${n === 1 ? '' : 's'}`;
        if (r.failure) {
          return `Wrote ${rows(r.written)} of ${r.total}, then Google failed: ${r.failure.message}\nThe rest stay pending; run /timesheet:submit again to retry. Timesheets folder: ${r.url}`;
        }
        const list = r.files.map((f) => `- ${f.name}: ${f.url}`).join('\n');
        return `Submitted ${rows(r.written)} (${fmtDuration(r.hours * 3600000)} logged).\n${list}\nAll timesheets: ${r.url}`;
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
try { dataDir = resolveDataDir(argIndex > 0 ? process.argv[argIndex + 1] : undefined); } catch {}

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
