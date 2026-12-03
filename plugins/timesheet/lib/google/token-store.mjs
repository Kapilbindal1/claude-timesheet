import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SERVICE = 'claude-timesheet';
const ACCOUNT = 'google-refresh-token';
const FILE = 'google-token';

const run = (cmd, args, input) => {
  try {
    return spawnSync(cmd, args, { input, encoding: 'utf8', timeout: 15000, windowsHide: true });
  } catch {
    return { status: -1, stdout: '' };
  }
};

const has = (cmd) => run(process.platform === 'win32' ? 'where' : 'which', [cmd]).status === 0;

const macKeychain = {
  name: 'keychain',
  available: () => process.platform === 'darwin' && has('security'),
  save: (token) => run('security', ['-i'], `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w "${token}"\n`).status === 0,
  load: () => {
    const r = run('security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w']);
    return r.status === 0 ? r.stdout.trim() || null : null;
  },
  clear: () => { run('security', ['delete-generic-password', '-s', SERVICE, '-a', ACCOUNT]); },
};

const linuxSecretTool = {
  name: 'secret-tool',
  available: () => process.platform === 'linux' && has('secret-tool'),
  save: (token) => run('secret-tool', ['store', '--label=Claude Timesheet', 'service', SERVICE, 'account', ACCOUNT], token).status === 0,
  load: () => {
    const r = run('secret-tool', ['lookup', 'service', SERVICE, 'account', ACCOUNT]);
    return r.status === 0 ? r.stdout.trim() || null : null;
  },
  clear: () => { run('secret-tool', ['clear', 'service', SERVICE, 'account', ACCOUNT]); },
};

function windowsDpapi(dataDir) {
  const file = path.join(dataDir, `${FILE}.dpapi`);
  const ps = (script, input) => {
    try {
      return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        input, encoding: 'utf8', timeout: 20000, windowsHide: true, env: { ...process.env, TS_TOKEN_FILE: file },
      });
    } catch {
      return { status: -1, stdout: '' };
    }
  };
  return {
    name: 'dpapi',
    available: () => process.platform === 'win32',
    save: (token) => ps('$t = [Console]::In.ReadToEnd().Trim(); ConvertTo-SecureString $t -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -Path $env:TS_TOKEN_FILE', token).status === 0,
    load: () => {
      if (!fs.existsSync(file)) return null;
      const r = ps('$s = Get-Content -Path $env:TS_TOKEN_FILE | ConvertTo-SecureString; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))');
      return r.status === 0 ? r.stdout.trim() || null : null;
    },
    clear: () => { try { fs.unlinkSync(file); } catch {} },
  };
}

function plainFile(dataDir) {
  const file = path.join(dataDir, `${FILE}.json`);
  return {
    name: 'file',
    available: () => true,
    save: (token) => {
      fs.writeFileSync(file, JSON.stringify({ refreshToken: token }), { mode: 0o600 });
      try { fs.chmodSync(file, 0o600); } catch {}
      return true;
    },
    load: () => {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')).refreshToken || null; } catch { return null; }
    },
    clear: () => { try { fs.unlinkSync(file); } catch {} },
  };
}

export function backends(dataDir) {
  if (process.env.TIMESHEET_TOKEN_STORE === 'file') return [plainFile(dataDir)];
  return [macKeychain, linuxSecretTool, windowsDpapi(dataDir), plainFile(dataDir)];
}

export function saveRefreshToken(dataDir, token) {
  for (const b of backends(dataDir)) {
    if (!b.available()) continue;
    if (b.save(token) && b.load() === token) return b.name;
    b.clear();
  }
  throw new Error('Could not store the Google sign-in on this computer.');
}

export function loadRefreshToken(dataDir, backendName) {
  const b = backends(dataDir).find((x) => x.name === backendName);
  return b && b.available() ? b.load() : null;
}

export function clearRefreshToken(dataDir) {
  for (const b of backends(dataDir)) if (b.available()) b.clear();
}
