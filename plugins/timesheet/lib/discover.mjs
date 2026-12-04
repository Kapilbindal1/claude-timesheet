import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readState, updateState } from './store.mjs';
import { SHEET_DIR, pathId, projectName } from './project.mjs';

const MONTH_FILE = /^\d{4}-\d{2}\.csv$/;
const SKIP = new Set(['node_modules', 'Library', 'AppData', 'Applications', 'Pictures', 'Music', 'Movies', 'Public', 'vendor', 'dist', 'build', 'target', 'venv', 'Pods']);
const MAX_DEPTH = 5;
const MAX_DIRS = 30000;
const MAX_MS = 3000;

const hasSheets = (dir) => {
  try { return fs.readdirSync(path.join(dir, SHEET_DIR)).some((f) => MONTH_FILE.test(f)); } catch { return false; }
};

// Folders under the home folder that hold a timesheet. Stops at a project once found, skips
// hidden and bulky folders, and gives up after a few seconds rather than hold a command up.
function scan(home, started) {
  const found = [];
  let seen = 0;
  const queue = [[home, 0]];
  while (queue.length) {
    const [dir, depth] = queue.shift();
    if (++seen > MAX_DIRS || Date.now() - started > MAX_MS) break;
    if (depth > 0 && hasSheets(dir)) { found.push(dir); continue; }
    if (depth >= MAX_DEPTH) continue;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name)) queue.push([path.join(dir, e.name), depth + 1]);
    }
  }
  return found;
}

// The list of projects lives in the plugin's data folder, which is removed when the plugin is
// uninstalled, while each project's .timesheet folder stays. This finds those folders again, so
// an old month can still be exported after a reinstall. Also takes the folder a command was run
// in. Returns the names of the projects it added.
export function discoverProjects(dataDir, { cwd = null, deep = true, now = Date.now() } = {}) {
  const known = new Set(Object.keys(readState(dataDir).projects));
  const ignored = new Set(readState(dataDir).ignored);
  const dirs = [];
  for (let dir = cwd ? pathId(cwd) : null; dir; dir = path.dirname(dir) === dir ? null : path.dirname(dir)) {
    if (hasSheets(dir)) { dirs.push(dir); break; }
  }
  if (deep) dirs.push(...scan(pathId(process.env.TIMESHEET_HOME || os.homedir()), now).map(pathId));
  const fresh = [...new Set(dirs)].filter((d) => !known.has(d) && !ignored.has(d));
  if (fresh.length) updateState(dataDir, (s) => { for (const d of fresh) s.projects[d] ||= { name: projectName(d) }; });
  return fresh.map(projectName);
}
