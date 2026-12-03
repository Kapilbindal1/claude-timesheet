// In-memory stand-in for the parts of Google Drive and Sheets the plugin uses.
const colIndex = (letters) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

export class FakeGoogle {
  constructor() {
    this.accounts = { alice: { name: 'Alice', email: 'alice@example.com', files: {} } };
    this.tokens = { 'rt-alice': 'alice' };
    this.access = {};
    this.offline = false;
    this.failWritesFor = null;
    this.ruleWrites = 0;
    this.nextId = 1;
    this.fetch = this.fetch.bind(this);
  }

  addAccount(key, name) {
    this.accounts[key] = { name, email: `${key}@example.com`, files: {} };
    this.tokens[`rt-${key}`] = key;
  }

  json(status, body) {
    return { ok: status < 400, status, json: async () => body };
  }

  parseRange(file, a1) {
    const m = /^'((?:[^']|'')*)'!([A-Z]*)(\d*)(?::([A-Z]*)(\d*))?$/.exec(a1);
    const title = m[1].replace(/''/g, "'");
    const sheet = file.sheets.find((s) => s.title === title);
    return { sheet, row: m[3] ? Number(m[3]) - 1 : 0, col: m[2] ? colIndex(m[2]) : 0, endCol: m[4] ? colIndex(m[4]) + 1 : 1000 };
  }

  cellValue(v) {
    const u = v.userEnteredValue || {};
    if ('numberValue' in u) return u.numberValue;
    if ('formulaValue' in u) return { formula: u.formulaValue };
    return u.stringValue ?? '';
  }

  async fetch(url, opts = {}) {
    if (this.offline) throw new TypeError('fetch failed');
    const u = new URL(url);
    const method = opts.method || 'GET';
    const body = opts.body && opts.headers?.['content-type']?.includes('json') ? JSON.parse(opts.body) : opts.body;

    if (u.host === 'oauth2.googleapis.com') {
      const p = new URLSearchParams(body);
      if (u.pathname === '/revoke') return this.json(200, {});
      const acct = this.tokens[p.get('refresh_token')];
      if (!acct) return this.json(400, { error: 'invalid_grant' });
      const at = `at-${acct}-${this.nextId++}`;
      this.access[at] = acct;
      return this.json(200, { access_token: at, expires_in: 3600 });
    }

    const acct = this.access[(opts.headers?.authorization || '').replace('Bearer ', '')];
    if (!acct) return this.json(401, { error: { message: 'bad token' } });
    const files = this.accounts[acct].files;
    let m;

    if (u.pathname === '/drive/v3/about') return this.json(200, { user: { displayName: this.accounts[acct].name, emailAddress: this.accounts[acct].email } });

    if (u.pathname === '/drive/v3/files' && method === 'GET') {
      const q = u.searchParams.get('q');
      const want = [...q.matchAll(/key='([^']+)' and value='([^']+)'/g)].map((x) => [x[1], x[2]]);
      const hit = Object.values(files).filter((f) => !f.trashed && want.every(([k, v]) => f.appProperties?.[k] === v));
      return this.json(200, { files: hit.map((f) => ({ id: f.id, name: f.name, appProperties: f.appProperties })) });
    }
    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const id = `file${this.nextId++}`;
      files[id] = { id, name: body.name, mimeType: body.mimeType, parents: body.parents || [], appProperties: body.appProperties, trashed: false, sheets: [] };
      if (body.mimeType.endsWith('spreadsheet')) files[id].sheets.push({ sheetId: 0, title: 'Sheet1', meta: [], grid: [], merges: [], rules: [] });
      return this.json(200, { id });
    }
    if ((m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname))) {
      const f = files[m[1]];
      if (!f) return this.json(404, { error: { message: 'File not found' } });
      if (method === 'PATCH') Object.assign(f, body);
      return this.json(200, { id: f.id, name: f.name, trashed: f.trashed });
    }

    if ((m = /^\/v4\/spreadsheets\/([^/:]+)$/.exec(u.pathname)) && method === 'GET') {
      const f = files[m[1]];
      if (!f) return this.json(404, { error: { message: 'not found' } });
      return this.json(200, {
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${f.id}/edit`,
        sheets: [...f.sheets].sort((a, b) => f.sheets.indexOf(a) - f.sheets.indexOf(b)).map((s, i) => ({
          properties: { sheetId: s.sheetId, title: s.title, index: i },
          developerMetadata: s.meta,
          conditionalFormats: s.rules,
        })),
      });
    }

    if ((m = /^\/v4\/spreadsheets\/([^/:]+):batchUpdate$/.exec(u.pathname))) {
      const f = files[m[1]];
      const titleOf = (id) => f.sheets.find((x) => x.sheetId === id)?.title || '';
      if (this.failWritesFor && body.requests.some((r) => r.updateCells?.start.rowIndex >= 2 && titleOf(r.updateCells.start.sheetId).startsWith(this.failWritesFor))) {
        return this.json(500, { error: { message: 'boom' } });
      }
      const sheet = (id) => f.sheets.find((s) => s.sheetId === id);
      const replies = [];
      for (const r of body.requests) {
        if (r.addSheet) {
          const s = { sheetId: 100 + this.nextId++, title: r.addSheet.properties.title, meta: [], grid: [], merges: [], rules: [] };
          f.sheets.splice(r.addSheet.properties.index ?? f.sheets.length, 0, s);
          replies.push({ addSheet: { properties: { sheetId: s.sheetId, title: s.title } } });
          continue;
        }
        if (r.updateSheetProperties) {
          const p = r.updateSheetProperties.properties;
          const s = sheet(p.sheetId);
          if (r.updateSheetProperties.fields.split(',').includes('title')) s.title = p.title;
          if (r.updateSheetProperties.fields.split(',').includes('index')) { f.sheets.splice(f.sheets.indexOf(s), 1); f.sheets.splice(p.index, 0, s); }
        } else if (r.createDeveloperMetadata) {
          const dm = r.createDeveloperMetadata.developerMetadata;
          sheet(dm.location.sheetId).meta.push({ metadataKey: dm.metadataKey, metadataValue: dm.metadataValue });
        } else if (r.updateCells) {
          const { start, rows } = r.updateCells;
          const g = sheet(start.sheetId).grid;
          rows.forEach((row, i) => {
            g[start.rowIndex + i] ||= [];
            row.values.forEach((v, j) => { g[start.rowIndex + i][start.columnIndex + j] = this.cellValue(v); });
          });
        } else if (r.insertDimension) {
          const { sheetId, startIndex, endIndex } = r.insertDimension.range;
          const g = sheet(sheetId).grid;
          while (g.length < startIndex) g.push([]);
          g.splice(startIndex, 0, ...Array.from({ length: endIndex - startIndex }, () => []));
        } else if (r.deleteDimension) {
          const { sheetId, startIndex, endIndex } = r.deleteDimension.range;
          sheet(sheetId).grid.splice(startIndex, endIndex - startIndex);
        } else if (r.deleteSheet) {
          f.sheets.splice(f.sheets.indexOf(sheet(r.deleteSheet.sheetId)), 1);
        } else if (r.mergeCells) {
          sheet(r.mergeCells.range.sheetId).merges.push(r.mergeCells.range);
        } else if (r.addConditionalFormatRule) {
          const { rule, index } = r.addConditionalFormatRule;
          sheet(rule.ranges[0].sheetId).rules.splice(index, 0, rule);
          this.ruleWrites++;
        } else if (r.deleteConditionalFormatRule) {
          sheet(r.deleteConditionalFormatRule.sheetId).rules.splice(r.deleteConditionalFormatRule.index, 1);
        }
        replies.push({});
      }
      return this.json(200, { replies });
    }

    if ((m = /^\/v4\/spreadsheets\/([^/]+)\/values\/(.+)$/.exec(u.pathname))) {
      const f = files[m[1]];
      const ref = decodeURIComponent(m[2]);
      if (ref.endsWith(':clear')) { this.parseRange(f, ref.slice(0, -6)).sheet.grid = []; return this.json(200, {}); }
      const { sheet, row, col, endCol } = this.parseRange(f, ref);
      if (method === 'PUT') {
        body.values.forEach((vals, i) => { sheet.grid[row + i] = [...vals]; });
        return this.json(200, {});
      }
      const out = sheet.grid.slice(row).map((r) => (r || []).slice(col, endCol).map((v) => (v && typeof v === 'object' ? 0 : v)));
      while (out.length && !out[out.length - 1].some((v) => v !== undefined && v !== '')) out.pop();
      return this.json(200, out.length ? { values: out } : {});
    }
    return this.json(404, { error: { message: `unhandled ${method} ${u.pathname}` } });
  }
}
