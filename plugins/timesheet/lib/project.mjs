import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SHEET_DIR = '.timesheet';

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function findGit(start) {
  let dir = path.resolve(start);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    let st = null;
    try { st = fs.statSync(dotGit); } catch {}
    if (st && st.isDirectory()) return { workTree: dir, root: dir, commonDir: dotGit, gitDir: dotGit };
    if (st && st.isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) || '');
      if (m) {
        const gitDir = path.resolve(dir, m[1].trim());
        const common = readText(path.join(gitDir, 'commondir'));
        if (common) {
          const commonDir = path.resolve(gitDir, common.trim());
          const root = path.basename(commonDir) === '.git' ? path.dirname(commonDir) : commonDir;
          return { workTree: dir, root, commonDir, gitDir };
        }
        return { workTree: dir, root: dir, commonDir: gitDir, gitDir };
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function pathId(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const homeDir = () => pathId(process.env.TIMESHEET_HOME || os.homedir());
const configDir = () => pathId(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));

// Folders that hold projects but are never a project themselves.
function catchAlls() {
  const home = homeDir();
  return [home, ...['Desktop', 'Documents', 'Downloads'].map((d) => pathId(path.join(home, d)))];
}

// Claude Code's own notes and transcripts, and temporary folders (unless a repository is there):
// work there belongs to no project.
const isNotes = (p) => inside(p, path.join(configDir(), 'projects'));

function isTemp(p) {
  if (process.env.TIMESHEET_HOME && inside(p, homeDir())) return false;
  return [os.tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'].map(pathId).some((t) => inside(p, t));
}

export function isClaudeNotesDir(cwd) {
  return Boolean(cwd) && inside(pathId(cwd), path.join(configDir(), 'projects'));
}

function markerRoot(start, stops) {
  let dir = start;
  for (;;) {
    if (stops.includes(dir)) return null;
    try { if (fs.statSync(path.join(dir, SHEET_DIR)).isDirectory()) return dir; } catch {}
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function childOf(parent, p) {
  const first = path.relative(parent, p).split(path.sep)[0];
  return first && first !== '..' ? path.join(parent, first) : null;
}

// The project folder a file or folder belongs to, or null when it belongs to none.
//   1. the git repository it is in (a worktree counts as its main repository)
//   2. the nearest folder above it that already has a timesheet
//   3. the folder directly under Desktop, Documents or Downloads
//   4. the folder the session was started in, when the file is inside it
//   5. the folder directly under the home folder
export function projectRoot(target, cwd) {
  if (typeof target !== 'string' || !target) return null;
  const p = pathId(path.resolve(cwd || '/', target.replace(/^~(?=$|[\\/])/, os.homedir())));
  if (isNotes(p)) return null;
  const stops = catchAlls();
  const home = stops[0];

  const git = findGit(p);
  if (git && !stops.includes(pathId(git.root))) return pathId(git.root);
  if (isTemp(p)) return null;

  const marked = markerRoot(p, stops);
  if (marked) return marked;

  const holder = stops.slice(1).find((s) => inside(p, s));
  if (holder) {
    const child = childOf(holder, p);
    return child && child !== p ? child : isDir(p) && child ? child : null;
  }

  const here = cwd ? pathId(cwd) : null;
  if (here && !stops.includes(here) && !isNotes(here) && !isTemp(here) && inside(p, here) && path.dirname(here) !== here) {
    if (!inside(here, home) || !hiddenUnder(home, here)) return here;
  }

  if (inside(p, home)) {
    const child = childOf(home, p);
    if (!child || hiddenUnder(home, child)) return null;
    return child !== p || isDir(p) ? child : null;
  }
  return null;
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

function hiddenUnder(home, p) {
  const first = path.relative(home, p).split(path.sep)[0];
  return first.startsWith('.') || first === 'Library' || first === 'AppData';
}

// The checked-out branch, or null. Kept only so a ticket id in its name can be found.
export function currentBranch(cwd) {
  const git = findGit(cwd);
  const m = git && /^ref:\s*refs\/heads\/(.+)$/m.exec(readText(path.join(git.gitDir, 'HEAD')) || '');
  return m ? m[1].trim().slice(0, 100) : null;
}

const ACRONYMS = new Set(['api', 'ui', 'ux', 'cli', 'sdk', 'ios', 'fe', 'be', 'ai', 'ml', 'mcp', 'crm', 'cms', 'erp', 'qa', 'db', 'css', 'html', 'js', 'ts', 'aws', 'gcp', 'seo', 'pdf', 'v2', 'v3']);

export function projectName(root) {
  const words = path.basename(String(root || ''))
    .replace(/\.git$/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_.\-]+/)
    .filter(Boolean);
  if (!words.length) return String(root || 'Project');
  return words.map((w) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ').slice(0, 60);
}

// The project of a folder: { root, name }, with root null when the folder belongs to no project.
export function resolveProject(cwd) {
  const root = projectRoot(cwd, cwd);
  return { root, id: root, name: root ? projectName(root) : path.basename(path.resolve(cwd)) };
}
