import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { CLIENT, SCOPE } from './client.mjs';
import { page } from './page.mjs';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

export class AuthError extends Error {
  constructor(message, { signInNeeded = false, offline = false } = {}) {
    super(message);
    this.signInNeeded = signInNeeded;
    this.offline = offline;
  }
}

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function openBrowser(url) {
  try {
    const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
      : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

async function postForm(url, params, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
  } catch {
    throw new AuthError("Couldn't reach Google. Check your internet connection.", { offline: true });
  }
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

export function startLoopbackLogin({ fetchImpl = fetch, timeoutMs = 5 * 60 * 1000 } = {}) {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(24));

  let settle;
  const result = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  result.catch(() => {});

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname !== '/') { res.writeHead(404).end(); return; }
    const done = (kind, title, text, next) => {
      res.writeHead(kind === 'ok' ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' }).end(page(kind, title, text, next));
    };
    if (u.searchParams.get('state') !== state) { done('error', 'This sign-in link has expired', 'A newer sign-in was started, or this one already finished.', 'Run /timesheet:login in Claude Code to try again.'); return; }
    const error = u.searchParams.get('error');
    if (error) {
      done('cancel', 'Sign-in cancelled', 'Timesheet was not connected to your Google account.', 'Run /timesheet:login in Claude Code whenever you want to try again.');
      finish(new AuthError(error === 'access_denied' ? 'Sign-in was cancelled in the browser.' : `Google sign-in failed (${error}).`));
      return;
    }
    const code = u.searchParams.get('code');
    try {
      const r = await postForm(TOKEN_URL, {
        code, client_id: CLIENT.id, client_secret: CLIENT.secret, redirect_uri: redirectUri,
        grant_type: 'authorization_code', code_verifier: verifier,
      }, fetchImpl);
      if (!r.ok || !r.body.refresh_token) throw new AuthError(`Google sign-in failed (${r.body.error || r.status}).`);
      done('ok', 'You’re signed in', 'Timesheet can now save your timesheets to your Google Drive. It only sees the files it creates.');
      finish(null, r.body);
    } catch (err) {
      done('error', 'Sign-in didn’t finish', 'Google didn’t complete the sign-in.', 'Go back to Claude Code to see why and try again.');
      finish(err);
    }
  });

  let redirectUri = '';
  let timer = null;
  const finish = (err, tokens) => {
    clearTimeout(timer);
    server.close();
    if (err) settle.reject(err); else settle.resolve(tokens);
  };

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      redirectUri = `http://127.0.0.1:${server.address().port}`;
      timer = setTimeout(() => finish(new AuthError('Sign-in timed out. Run /timesheet:login to try again.')), timeoutMs);
      const url = `${AUTH_URL}?${new URLSearchParams({
        client_id: CLIENT.id,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: SCOPE,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        access_type: 'offline',
        prompt: 'consent',
      })}`;
      resolve({ url, result, cancel: () => finish(new AuthError('Sign-in was cancelled.')) });
    });
  });
}

export async function refreshAccessToken(refreshToken, fetchImpl = fetch) {
  const r = await postForm(TOKEN_URL, {
    refresh_token: refreshToken, client_id: CLIENT.id, client_secret: CLIENT.secret, grant_type: 'refresh_token',
  }, fetchImpl);
  if (r.ok && r.body.access_token) return { token: r.body.access_token, expiresAt: Date.now() + (r.body.expires_in || 3600) * 1000 };
  if (r.body.error === 'invalid_grant' || r.status === 400 || r.status === 401) {
    throw new AuthError('Your Google sign-in has expired. Run /timesheet:login to sign in again.', { signInNeeded: true });
  }
  throw new AuthError(`Google returned an error (${r.body.error || r.status}). Try again in a minute.`);
}

export async function revokeToken(token, fetchImpl = fetch) {
  try { await postForm(REVOKE_URL, { token }, fetchImpl); } catch {}
}
