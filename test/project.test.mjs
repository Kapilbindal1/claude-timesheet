import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveProject, normalizeRemote } from '../plugins/timesheet/lib/project.mjs';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-proj-')));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });

test('remote URLs normalize to one id', () => {
  const want = 'github.com/acme/app';
  for (const u of [
    'git@github.com:acme/app.git',
    'https://github.com/acme/app.git',
    'https://user:tok@GitHub.com/acme/app/',
    'ssh://git@github.com:22/acme/app.git',
    'ssh://git@github.com/acme/app',
  ]) assert.equal(normalizeRemote(u), want, u);
});

test('repo with remote uses the remote; subfolders and worktrees are the same project', () => {
  const dir = tmp();
  const repo = path.join(dir, 'my-app');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/my-app.git');
  git(repo, '-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
  git(repo, 'worktree', 'add', '-q', path.join(dir, 'wt-feature'));

  const main = resolveProject(repo);
  assert.deepEqual([main.id, main.name], ['github.com/acme/my-app', 'my-app']);
  assert.equal(resolveProject(path.join(repo, 'src')).id, main.id);
  const wt = resolveProject(path.join(dir, 'wt-feature'));
  assert.deepEqual([wt.id, wt.name], [main.id, 'my-app']);
});

test('repo without a remote uses its root path; worktrees match', () => {
  const dir = tmp();
  const repo = path.join(dir, 'local-only');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, '-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
  git(repo, 'worktree', 'add', '-q', path.join(dir, 'wt'));
  assert.equal(resolveProject(repo).id, repo);
  assert.equal(resolveProject(path.join(dir, 'wt')).id, repo);
});

test('a plain folder uses the cwd', () => {
  const dir = tmp();
  const p = resolveProject(dir);
  assert.deepEqual([p.id, p.name], [dir, path.basename(dir)]);
});
