import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveProject } from './project.mjs';

const dataDir = process.env.TIMESHEET_DATA || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GREEN = '\x1b[32m';
const GREY = '\x1b[90m';
const AMBER = '\x1b[33m';
const RESET = '\x1b[0m';

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch { return ''; }
}

function timesheet(input) {
  const state = readJson(path.join(dataDir, 'state.json'));
  const auto = Number(state?.settings?.autoHours ?? 24) > 0;
  const held = auto ? Object.keys(state?.parked || {}).length > 0 : state?.reviewFlag?.needed;
  const signIn = auto && state?.auto?.last?.reason === 'signin';
  const flag = signIn ? ` ${AMBER}(sign-in needed)${RESET}` : held ? ` ${AMBER}(review needed)${RESET}` : '';
  return status(state, input) + flag;
}

function status(state, input) {
  if (!state || !state.tracking) return `${GREY}○ Timesheet inactive${RESET}`;
  if (state.paused && (!state.paused.until || Date.now() < state.paused.until)) return `${AMBER}⏸ Timesheet paused${RESET}`;
  const cwd = input?.workspace?.current_dir || input?.cwd || process.cwd();
  try {
    if (Array.isArray(state.ignored) && state.ignored.includes(resolveProject(cwd).id)) {
      return `${GREY}○ Timesheet inactive · ignored project${RESET}`;
    }
  } catch {}
  return `${GREEN}●${RESET} Timesheet active`;
}

// On Windows, Claude Code runs status line commands with Git Bash, or PowerShell without it; do the same.
function shellFor() {
  if (process.platform !== 'win32') return true;
  const candidates = [
    process.env.CLAUDE_CODE_GIT_BASH_PATH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ].filter(Boolean);
  return candidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || 'powershell.exe';
}

function other(raw) {
  const command = readJson(path.join(dataDir, 'statusline.json'))?.combineWith;
  if (!command) return '';
  try {
    const r = spawnSync(command, { shell: shellFor(), input: raw, encoding: 'utf8', timeout: 5000, windowsHide: true });
    return r.status === 0 && r.stdout ? r.stdout.replace(/\s+$/, '') : '';
  } catch {
    return '';
  }
}

const raw = readStdin();
let input = null;
try { input = JSON.parse(raw); } catch {}
const mine = timesheet(input);
const theirs = other(raw);
process.stdout.write((theirs ? `${theirs}  ${GREY}│${RESET}  ${mine}` : mine) + '\n');
