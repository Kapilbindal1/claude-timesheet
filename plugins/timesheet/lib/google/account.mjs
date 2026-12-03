import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from '../store.mjs';
import { GoogleApi } from './api.mjs';
import { AuthError, refreshAccessToken, revokeToken } from './oauth.mjs';
import { saveRefreshToken, loadRefreshToken, clearRefreshToken } from './token-store.mjs';

const LINK = 'google.json';
let cache = { token: null, expiresAt: 0 };

export function readLink(dataDir) {
  try { return JSON.parse(fs.readFileSync(path.join(dataDir, LINK), 'utf8')); } catch { return null; }
}

function writeLink(dataDir, link) {
  writeJsonAtomic(path.join(dataDir, LINK), link);
}

const signInNeeded = () => new AuthError('Not signed in to Google. Run /timesheet:login.', { signInNeeded: true });

export function makeApi(dataDir, fetchImpl = fetch) {
  const link = readLink(dataDir);
  if (!link?.backend) throw signInNeeded();
  const getAccessToken = async (force) => {
    if (!force && cache.token && cache.expiresAt - 60000 > Date.now()) return cache.token;
    const refresh = loadRefreshToken(dataDir, link.backend);
    if (!refresh) throw signInNeeded();
    cache = await refreshAccessToken(refresh, fetchImpl);
    return cache.token;
  };
  return new GoogleApi({ getAccessToken, fetchImpl });
}

export const projectKey = (projectId) => crypto.createHash('sha1').update(String(projectId)).digest('hex').slice(0, 16);
export const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}`;

async function ensureFile(dataDir, api, { cached, props, create }) {
  if (cached && await api.fileInfo(cached)) return { id: cached, created: false };
  const found = await api.findFile(props);
  if (found) return { id: found, created: false };
  return { id: await create(), created: true };
}

export async function ensureFolder(dataDir, api) {
  const link = readLink(dataDir) || {};
  const user = link.name || (await api.user()).name;
  const { id } = await ensureFile(dataDir, api, {
    cached: link.folderId,
    props: { timesheetKind: 'folder' },
    create: () => api.createFolder(`Timesheets – ${user}`, { timesheetKind: 'folder' }),
  });
  if (link.folderId !== id) writeLink(dataDir, { ...readLink(dataDir), folderId: id, folderUrl: folderUrl(id) });
  return { id, url: folderUrl(id), user };
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthFileName = (month, user) => `Timesheet – ${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)} – ${user}`;

// One spreadsheet per month, holding a Summary tab and a tab per project.
export async function ensureMonthFile(dataDir, api, folder, month, { create = true } = {}) {
  const link = readLink(dataDir) || {};
  const props = { timesheetKind: 'month', timesheetMonth: month };
  const cached = link.months?.[month];
  let id = cached && await api.fileInfo(cached) ? cached : await api.findFile(props);
  if (!id) {
    if (!create) return null;
    id = await api.createSpreadsheet(monthFileName(month, folder.user), props, folder.id);
  }
  if (cached !== id) {
    const fresh = readLink(dataDir) || {};
    writeLink(dataDir, { ...fresh, months: { ...(fresh.months || {}), [month]: id } });
  }
  const sheet = await api.spreadsheet(id);
  if (!sheet.summary) await api.addSummaryTab(sheet);
  return sheet;
}

export async function completeLogin(dataDir, tokens, fetchImpl = fetch) {
  const backend = saveRefreshToken(dataDir, tokens.refresh_token);
  cache = { token: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in || 3600) * 1000 };
  const previous = readLink(dataDir);
  writeLink(dataDir, { backend, linkedAt: Date.now() });
  const api = makeApi(dataDir, fetchImpl);
  let user;
  try {
    user = await api.user();
  } catch (err) {
    clearRefreshToken(dataDir);
    try { fs.unlinkSync(path.join(dataDir, LINK)); } catch {}
    cache = { token: null, expiresAt: 0 };
    if (/has not been used in project|is disabled/i.test(err.message)) {
      throw new AuthError('Signed in, but the Google Drive or Sheets API is not enabled for this app. The app owner needs to enable it in Google Cloud Console, then run /timesheet:login again.');
    }
    throw err;
  }
  const same = previous && previous.email === user.email;
  const keep = same ? { folderId: previous.folderId, folderUrl: previous.folderUrl, months: previous.months } : {};
  writeLink(dataDir, { backend, linkedAt: Date.now(), name: user.name, email: user.email, ...keep });
  const folder = await ensureFolder(dataDir, api);
  return { user, url: folder.url };
}

export async function logout(dataDir, fetchImpl = fetch) {
  const link = readLink(dataDir);
  if (link?.backend) {
    const refresh = loadRefreshToken(dataDir, link.backend);
    if (refresh) await revokeToken(refresh, fetchImpl);
  }
  clearRefreshToken(dataDir);
  cache = { token: null, expiresAt: 0 };
  try { fs.unlinkSync(path.join(dataDir, LINK)); } catch {}
  return link;
}

export function resetTokenCache() {
  cache = { token: null, expiresAt: 0 };
}
