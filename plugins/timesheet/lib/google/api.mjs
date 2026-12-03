import { AuthError } from './oauth.mjs';
import { APP_PROPERTY } from './client.mjs';
import { monthTabRequests, overviewRequests, isOurRule, ruleSignature, tabColorFor, colLetter } from './style.mjs';
import { daysOfMonth, toSerial, FIRST_ROW, labelText, readModel, planMonth, isEntryId } from './layout.mjs';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const HEADERS = ['Date', 'Title', 'Description', 'Real time (h)', 'Logged time (h)', 'Entry ID'];
const PROJECT_KEY = 'timesheetProject';
const TAB_KEY = 'timesheetTab';
export const SUMMARY = 'Summary';

const hexColor = (h) => ({ red: parseInt(h.slice(1, 3), 16) / 255, green: parseInt(h.slice(3, 5), 16) / 255, blue: parseInt(h.slice(5, 7), 16) / 255 });
function uniqueTitle(name, tabs) {
  let base = String(name || 'Project').replace(/[[\]*?:/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Project';
  if (base.toLowerCase().startsWith('summary')) base = `${base} project`;
  const taken = new Set(tabs.map((t) => t.title.toLowerCase()));
  let title = base;
  for (let n = 2; taken.has(title.toLowerCase()); n++) title = `${base} (${n})`;
  return title;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const quoteTab = (title) => `'${title.replace(/'/g, "''")}'`;
const str = (v) => ({ userEnteredValue: { stringValue: String(v ?? '') } });
const num = (v) => ({ userEnteredValue: { numberValue: Number(v) } });
const formula = (v) => ({ userEnteredValue: { formulaValue: v } });

export class GoogleApi {
  constructor({ getAccessToken, fetchImpl = fetch }) {
    this.getAccessToken = getAccessToken;
    this.fetch = fetchImpl;
  }

  async request(method, url, body, attempt = 0) {
    const token = await this.getAccessToken(attempt > 0);
    let res;
    try {
      res = await this.fetch(url, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new AuthError("Couldn't reach Google. Check your internet connection.", { offline: true });
    }
    if (res.status === 401 && attempt === 0) return this.request(method, url, body, 1);
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await sleep(500 * 2 ** attempt);
      return this.request(method, url, body, attempt + 1);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      if (res.status === 401) throw new AuthError('Your Google sign-in has expired. Run /timesheet:login to sign in again.', { signInNeeded: true });
      throw Object.assign(new AuthError(`Google returned an error: ${msg}`), { status: res.status });
    }
    return data;
  }

  batch(id, requests) {
    return requests.length ? this.request('POST', `${SHEETS}/${id}:batchUpdate`, { requests }) : null;
  }

  async user() {
    const r = await this.request('GET', `${DRIVE}/about?fields=user(displayName,emailAddress)`);
    return { name: r.user?.displayName || r.user?.emailAddress || 'me', email: r.user?.emailAddress || '' };
  }

  // Files are tagged with app properties so any computer signed in to the same account finds them.
  async findFile(props) {
    const all = { [APP_PROPERTY.key]: APP_PROPERTY.value, ...props };
    const q = [...Object.entries(all).map(([k, v]) => `appProperties has { key='${k}' and value='${v}' }`), 'trashed=false'].join(' and ');
    const r = await this.request('GET', `${DRIVE}/files?${new URLSearchParams({ q, fields: 'files(id,name,createdTime)', orderBy: 'createdTime', pageSize: '10' })}`);
    return r.files?.[0]?.id || null;
  }

  async findFiles(props) {
    const all = { [APP_PROPERTY.key]: APP_PROPERTY.value, ...props };
    const q = [...Object.entries(all).map(([k, v]) => `appProperties has { key='${k}' and value='${v}' }`), 'trashed=false'].join(' and ');
    const r = await this.request('GET', `${DRIVE}/files?${new URLSearchParams({ q, fields: 'files(id,name,appProperties)', pageSize: '200' })}`);
    return r.files || [];
  }

  async fileInfo(id) {
    try {
      const r = await this.request('GET', `${DRIVE}/files/${id}?fields=id,name,trashed`);
      return r.trashed ? null : r;
    } catch (err) {
      if (err.status === 404 || err.status === 403) return null;
      throw err;
    }
  }

  async createFile(name, mimeType, props, folderId) {
    const r = await this.request('POST', `${DRIVE}/files?fields=id`, {
      name,
      mimeType,
      ...(folderId ? { parents: [folderId] } : {}),
      appProperties: { [APP_PROPERTY.key]: APP_PROPERTY.value, ...props },
    });
    return r.id;
  }

  createFolder(name, props) { return this.createFile(name, FOLDER_MIME, props); }
  createSpreadsheet(name, props, folderId) { return this.createFile(name, SHEET_MIME, props, folderId); }

  async renameFile(id, name) {
    await this.request('PATCH', `${DRIVE}/files/${id}`, { name });
  }

  async spreadsheet(id) {
    const fields = 'spreadsheetUrl,sheets(properties(sheetId,title,index),developerMetadata(metadataKey,metadataValue))';
    const r = await this.request('GET', `${SHEETS}/${id}?fields=${encodeURIComponent(fields)}`);
    const meta = (s, key) => (s.developerMetadata || []).find((m) => m.metadataKey === key)?.metadataValue || null;
    const tabs = (r.sheets || []).map((s) => ({
      sheetId: s.properties.sheetId,
      title: s.properties.title,
      index: s.properties.index,
      project: meta(s, PROJECT_KEY),
      summary: meta(s, TAB_KEY) === 'summary',
    }));
    return { id, url: r.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${id}/edit`, tabs, summary: tabs.find((t) => t.summary) || null };
  }

  // The Summary tab is first. A new file's empty starter tab becomes the Summary.
  async addSummaryTab(sheet) {
    let sheetId = null;
    const untagged = sheet.tabs.filter((t) => !t.project && !t.summary);
    if (sheet.tabs.length === 1 && untagged.length === 1) {
      const v = await this.request('GET', `${SHEETS}/${sheet.id}/values/${encodeURIComponent(`${quoteTab(untagged[0].title)}!A1:F5`)}`);
      if (!v.values?.length) {
        sheetId = untagged[0].sheetId;
        sheet.tabs.splice(0, 1);
      }
    }
    const title = sheet.tabs.some((t) => t.title === SUMMARY) ? `${SUMMARY} (timesheet)` : SUMMARY;
    if (sheetId === null) {
      const r = await this.batch(sheet.id, [{ addSheet: { properties: { title, index: 0 } } }]);
      sheetId = r.replies[0].addSheet.properties.sheetId;
    }
    await this.batch(sheet.id, [
      { updateSheetProperties: { properties: { sheetId, title, index: 0, tabColorStyle: { rgbColor: { red: 0.118, green: 0.161, blue: 0.231 } } }, fields: 'title,index,tabColorStyle' } },
      { createDeveloperMetadata: { developerMetadata: { metadataKey: TAB_KEY, metadataValue: 'summary', location: { sheetId }, visibility: 'DOCUMENT' } } },
    ]);
    const tab = { sheetId, title, index: 0, project: null, summary: true };
    sheet.tabs.unshift(tab);
    sheet.summary = tab;
    return tab;
  }

  // A project tab lists every day of the month: headers, a month total, then one row per day.
  async addProjectTab(sheet, month, key, name) {
    const title = uniqueTitle(name, sheet.tabs);
    const r = await this.batch(sheet.id, [{ addSheet: { properties: { title, index: sheet.tabs.length } } }]);
    const sheetId = r.replies[0].addSheet.properties.sheetId;
    const rows = [
      { values: HEADERS.map(str) },
      { values: [str('Total'), str(''), str(''), formula(`=SUM(D${FIRST_ROW + 1}:D)`), formula(`=SUM(E${FIRST_ROW + 1}:E)`), str('')] },
      ...daysOfMonth(month).map((d) => ({ values: [num(toSerial(d))] })),
    ];
    await this.batch(sheet.id, [
      { createDeveloperMetadata: { developerMetadata: { metadataKey: PROJECT_KEY, metadataValue: key, location: { sheetId }, visibility: 'DOCUMENT' } } },
      { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows, fields: 'userEnteredValue' } },
      { updateSheetProperties: { properties: { sheetId, tabColorStyle: { rgbColor: hexColor(tabColorFor(key)) } }, fields: 'tabColorStyle' } },
      ...monthTabRequests(sheetId),
    ]);
    const tab = { sheetId, title, index: sheet.tabs.length, project: key, summary: false };
    sheet.tabs.push(tab);
    return tab;
  }

  async renameTab(sheet, tab, name) {
    const title = uniqueTitle(name, sheet.tabs.filter((t) => t !== tab));
    if (title === tab.title) return;
    await this.batch(sheet.id, [{ updateSheetProperties: { properties: { sheetId: tab.sheetId, title }, fields: 'title' } }]);
    tab.title = title;
  }

  // Moves the rows the plugin wrote from one project tab into another. The emptied tab is deleted
  // unless it holds something typed by hand.
  async joinTab(sheet, from, to) {
    const rows = await this.monthRows(sheet.id, from.title);
    const model = readModel(rows);
    const entries = rows.map((r, i) => ({ r, m: model[i] }))
      .filter(({ m }) => m.date && isEntryId(m.id))
      .map(({ r, m }) => ({ date: m.date, title: r[1] ?? '', description: r[2] ?? '', realHours: Number(r[3]) || 0, loggedHours: Number(r[4]) || 0, entryId: m.id }));
    const ops = planMonth(await this.monthRows(sheet.id, to.title), entries);
    if (ops.length) await this.applyMonthOps(sheet.id, to.sheetId, ops);
    const handTyped = model.some((m) => m.filled && !m.id);
    if (handTyped) {
      const clear = model.map((m, i) => ({ m, i })).filter(({ m }) => m.date && isEntryId(m.id)).map(({ i }) => ({ updateCells: {
        start: { sheetId: from.sheetId, rowIndex: FIRST_ROW + i, columnIndex: 1 },
        rows: [{ values: [1, 2, 3, 4, 5].map(() => ({})) }],
        fields: 'userEnteredValue',
      } }));
      if (clear.length) await this.batch(sheet.id, clear);
      return false;
    }
    await this.batch(sheet.id, [{ deleteSheet: { sheetId: from.sheetId } }]);
    sheet.tabs.splice(sheet.tabs.indexOf(from), 1);
    return true;
  }

  async monthRows(id, title) {
    const range = encodeURIComponent(`${quoteTab(title)}!A${FIRST_ROW + 1}:F`);
    const r = await this.request('GET', `${SHEETS}/${id}/values/${range}?valueRenderOption=UNFORMATTED_VALUE`);
    return r.values || [];
  }

  async applyMonthOps(id, sheetId, ops) {
    const requests = [];
    for (const o of ops) {
      if (o.op === 'insert') {
        requests.push({ insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: o.row, endIndex: o.row + 1 }, inheritFromBefore: o.row > FIRST_ROW } });
      } else if (o.op === 'entry') {
        const e = o.entry;
        requests.push({ updateCells: {
          start: { sheetId, rowIndex: o.row, columnIndex: 0 },
          rows: [{ values: [num(toSerial(e.date)), str(e.title), str(e.description), num(e.realHours), num(e.loggedHours), str(e.entryId)] }],
          fields: 'userEnteredValue',
        } });
      } else if (o.op === 'grow') {
        requests.push({ updateCells: {
          start: { sheetId, rowIndex: o.row, columnIndex: 3 },
          rows: [{ values: [num(o.entry.realHours), num(o.entry.loggedHours), str(o.entry.entryId)] }],
          fields: 'userEnteredValue',
        } });
      } else if (o.op === 'label') {
        requests.push({ updateCells: {
          start: { sheetId, rowIndex: o.row, columnIndex: 1 },
          rows: [{ values: [str(labelText(o.label)), str(''), str(''), str(''), str(o.label.kind)] }],
          fields: 'userEnteredValue',
        } });
        requests.push({ mergeCells: { range: { sheetId, startRowIndex: o.row, endRowIndex: o.row + 1, startColumnIndex: 1, endColumnIndex: 5 }, mergeType: 'MERGE_ALL' } });
      }
    }
    await this.batch(id, requests);
  }

  // Summary: every day of the month, a column per project tab (formulas, so hand edits count), day totals, and notes.
  async writeSummary(sheet, month, notes) {
    const tabs = sheet.tabs.filter((t) => t.project).sort((a, b) => a.title.localeCompare(b.title));
    const days = daysOfMonth(month);
    const text = (v) => (/^[=+\-@']/.test(v) ? `'${v}` : v);
    const last = FIRST_ROW + days.length;
    const totalCol = colLetter(tabs.length + 1);
    const header = ['Date', ...tabs.map((t) => text(t.title)), 'Total', 'Note'];
    const totals = ['Total', ...[...tabs, null].map((_, i) => `=SUM(${colLetter(i + 1)}${FIRST_ROW + 1}:${colLetter(i + 1)}${last})`), ''];
    const dayRows = days.map((d, i) => {
      const row = FIRST_ROW + 1 + i;
      const cells = tabs.map((t) => `=SUMIF(${quoteTab(t.title)}!$A$${FIRST_ROW + 1}:$A,$A${row},${quoteTab(t.title)}!$E$${FIRST_ROW + 1}:$E)`);
      const total = tabs.length ? `=SUM(B${row}:${colLetter(tabs.length)}${row})` : 0;
      return [toSerial(d), ...cells, total, text(notes[d] || '')];
    });
    const title = quoteTab(sheet.summary.title);
    await this.request('POST', `${SHEETS}/${sheet.id}/values/${encodeURIComponent(`${title}!A1:ZZ`)}:clear`, {});
    await this.request('PUT', `${SHEETS}/${sheet.id}/values/${encodeURIComponent(`${title}!A1`)}?valueInputOption=USER_ENTERED`, {
      values: [header, totals, ...dayRows],
    });
    await this.batch(sheet.id, overviewRequests(sheet.summary.sheetId, header.length, last));
    return header.length;
  }

  // want: Map(sheetId -> rules). Our rules are replaced only when they differ.
  async syncRules(id, want) {
    const fields = 'sheets(properties.sheetId,conditionalFormats)';
    const r = await this.request('GET', `${SHEETS}/${id}?fields=${encodeURIComponent(fields)}`);
    const requests = [];
    for (const sheet of r.sheets || []) {
      const sheetId = sheet.properties.sheetId;
      if (!want.has(sheetId)) continue;
      const have = (sheet.conditionalFormats || []).map((rule, index) => ({ rule, index })).filter((x) => isOurRule(x.rule));
      const expected = want.get(sheetId);
      const same = have.length === expected.length && have.every((x, i) => x.index === i && ruleSignature(x.rule) === ruleSignature(expected[i]));
      if (same) continue;
      for (const x of [...have].reverse()) requests.push({ deleteConditionalFormatRule: { sheetId, index: x.index } });
      expected.forEach((rule, index) => requests.push({ addConditionalFormatRule: { index, rule } }));
    }
    await this.batch(id, requests);
  }
}
