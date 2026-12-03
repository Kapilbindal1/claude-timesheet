import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomic } from './store.mjs';
import { ensurePrivateDir } from './paths.mjs';

const LIB = path.dirname(fileURLToPath(import.meta.url));
const FILES = ['statusline.mjs', 'project.mjs'];

const binDir = (dataDir) => path.join(dataDir, 'bin');
const fwd = (p) => p.split(path.sep).join('/');

export function settingsPath() {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json');
}

export function ourCommand(dataDir) {
  return `node "${fwd(path.join(binDir(dataDir), 'statusline.mjs'))}"`;
}

export function syncStatuslineFiles(dataDir, { onlyIfInstalled = false } = {}) {
  const dir = binDir(dataDir);
  if (onlyIfInstalled && !fs.existsSync(dir)) return;
  ensurePrivateDir(dir);
  for (const f of FILES) {
    const src = fs.readFileSync(path.join(LIB, f));
    const dest = path.join(dir, f);
    let cur = null;
    try { cur = fs.readFileSync(dest); } catch {}
    if (!cur || !cur.equals(src)) fs.writeFileSync(dest, src, { mode: 0o600 });
  }
}

function readSettings() {
  const file = settingsPath();
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch {
    throw new Error(`Could not read ${file} (it is not valid JSON), so the status line was not changed.`);
  }
}

export function inspectStatusline(dataDir) {
  const current = readSettings().statusLine;
  if (!current || !current.command) return { kind: 'none' };
  if (current.command === ourCommand(dataDir)) return { kind: 'ours' };
  return { kind: 'other', command: current.command };
}

export function installStatusline(dataDir, mode) {
  syncStatuslineFiles(dataDir);
  const settings = readSettings();
  const previous = settings.statusLine;
  const metaFile = path.join(dataDir, 'statusline.json');
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) || {}; } catch {}
  const foreign = previous?.command && previous.command !== ourCommand(dataDir) ? previous : null;
  if (foreign) meta.previous = foreign;
  if (mode === 'combine') {
    if (foreign) meta.combineWith = foreign.command;
  } else {
    delete meta.combineWith;
  }
  writeJsonAtomic(metaFile, meta);
  settings.statusLine = { ...(previous?.padding !== undefined ? { padding: previous.padding } : {}), type: 'command', command: ourCommand(dataDir) };
  writeJsonAtomic(settingsPath(), settings);
}

export const OWN_TOOLS_RULE = 'mcp__plugin_timesheet_timesheet__*';

export function ownToolsAllowed() {
  const allow = readSettings().permissions?.allow;
  return Array.isArray(allow) && allow.includes(OWN_TOOLS_RULE);
}

// Undoes what /timesheet:start changed in the user's settings: the status line goes back to what it
// was before (or is removed), and the permission rule for the plugin's own tools is taken out.
export function removeFromSettings(dataDir) {
  const settings = readSettings();
  const done = [];
  if (settings.statusLine?.command === ourCommand(dataDir)) {
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(dataDir, 'statusline.json'), 'utf8')) || {}; } catch {}
    if (meta.previous?.command) {
      settings.statusLine = meta.previous;
      done.push('Status line: your earlier status line is back.');
    } else {
      delete settings.statusLine;
      done.push('Status line: the Timesheet indicator is removed.');
    }
    try { fs.unlinkSync(path.join(dataDir, 'statusline.json')); } catch {}
  }
  const allow = settings.permissions?.allow;
  if (Array.isArray(allow) && allow.includes(OWN_TOOLS_RULE)) {
    settings.permissions.allow = allow.filter((r) => r !== OWN_TOOLS_RULE);
    done.push("Permissions: the rule that allowed Timesheet's own tools is removed.");
  }
  if (done.length) writeJsonAtomic(settingsPath(), settings);
  return done;
}

export function allowOwnTools() {
  const settings = readSettings();
  settings.permissions ||= {};
  const allow = Array.isArray(settings.permissions.allow) ? settings.permissions.allow : [];
  if (allow.includes(OWN_TOOLS_RULE)) return false;
  settings.permissions.allow = [...allow, OWN_TOOLS_RULE];
  writeJsonAtomic(settingsPath(), settings);
  return true;
}
