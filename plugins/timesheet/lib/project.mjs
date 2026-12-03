import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

function remoteUrl(commonDir) {
  const config = readText(path.join(commonDir, 'config'));
  if (!config) return null;
  const remotes = [];
  let current = null;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    const section = /^\[\s*remote\s+"(.+)"\s*\]$/.exec(line);
    if (section) { current = section[1]; continue; }
    if (line.startsWith('[')) { current = null; continue; }
    const url = current && /^url\s*=\s*(.+)$/.exec(line);
    if (url) remotes.push({ name: current, url: url[1].trim() });
  }
  return (remotes.find((r) => r.name === 'origin') || remotes[0])?.url || null;
}

export function normalizeRemote(url) {
  let u = url.trim();
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/.exec(u);
  if (scp && !/^[a-z]+:\/\//i.test(u)) {
    u = `${scp[1]}/${scp[2]}`;
  } else {
    u = u.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '');
    u = u.replace(/^([^/]+):\d+\//, '$1/');
  }
  u = u.replace(/\/+$/, '').replace(/\.git$/i, '');
  const slash = u.indexOf('/');
  return slash === -1 ? u.toLowerCase() : u.slice(0, slash).toLowerCase() + u.slice(slash);
}

export function pathId(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

// The checked-out branch, or null. Kept only so a ticket id in its name can be found.
export function currentBranch(cwd) {
  const git = findGit(cwd);
  const m = git && /^ref:\s*refs\/heads\/(.+)$/m.exec(readText(path.join(git.gitDir, 'HEAD')) || '');
  return m ? m[1].trim().slice(0, 100) : null;
}

export function resolveProject(cwd) {
  const git = findGit(cwd);
  if (git) {
    const remote = remoteUrl(git.commonDir);
    const id = remote ? normalizeRemote(remote) : pathId(git.root);
    return {
      id,
      name: (remote && id.split('/').pop()) || path.basename(git.root),
      root: git.root,
    };
  }
  const dir = path.resolve(cwd);
  return { id: pathId(dir), name: path.basename(dir) || dir, root: dir };
}

// Claude Code keeps its own notes and transcripts in <config dir>/projects. Work there is
// housekeeping for whatever the session was already working on, not a project of its own.
export function isClaudeNotesDir(cwd) {
  if (!cwd) return false;
  const base = pathId(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects'));
  const dir = pathId(cwd);
  return dir === base || dir.startsWith(base + path.sep);
}
