import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { projectRoot, projectName, resolveProject } from '../plugins/timesheet/lib/project.mjs';
import { HOME } from './helpers.mjs';

const mk = (...parts) => { const d = path.join(HOME, ...parts); fs.mkdirSync(d, { recursive: true }); return d; };

test('a git repository is the project, from any file inside it; a worktree counts as its main repository', () => {
  const repo = mk('code', 'api');
  fs.mkdirSync(path.join(repo, '.git'));
  assert.equal(projectRoot(path.join(repo, 'src', 'deep', 'a.js')), repo);
  const tree = mk('code', 'api-tree');
  const gitDir = path.join(repo, '.git', 'worktrees', 'tree');
  fs.mkdirSync(gitDir, { recursive: true });
  fs.writeFileSync(path.join(gitDir, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${gitDir}\n`);
  assert.equal(projectRoot(path.join(tree, 'x.js')), repo);
});

test('a plain folder on the Desktop is a project; loose files on the Desktop are not', () => {
  const docs = mk('Desktop', 'client-docs');
  assert.equal(projectRoot(path.join(docs, 'notes', 'brief.md')), docs);
  assert.equal(projectRoot(docs), docs);
  fs.writeFileSync(path.join(HOME, 'Desktop', 'loose.txt'), 'x');
  assert.equal(projectRoot(path.join(HOME, 'Desktop', 'loose.txt')), null);
  assert.equal(projectRoot(path.join(HOME, 'Desktop')), null);
  assert.equal(projectRoot(HOME), null);
});

test('a folder that already has a timesheet stays the project for everything under it', () => {
  const client = mk('work', 'client-a');
  fs.mkdirSync(path.join(client, '.timesheet'));
  assert.equal(projectRoot(path.join(client, 'docs', 'plan.md')), client);
});

test('elsewhere under home: the folder the session is in, else the top folder; hidden folders are no project', () => {
  const client = mk('jobs', 'client-b');
  assert.equal(projectRoot(path.join(client, 'plan.md'), client), client);
  assert.equal(projectRoot(path.join(client, 'plan.md'), HOME), path.join(HOME, 'jobs'));
  mk('.config', 'tool');
  assert.equal(projectRoot(path.join(HOME, '.config', 'tool', 'a.json'), HOME), null);
});

test("Claude Code's own notes folder belongs to no project; names are made readable", () => {
  assert.equal(projectRoot(path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'x', 'memory', 'a.md')), null);
  assert.equal(projectName('/a/billing-api'), 'Billing API');
  assert.equal(projectName('/a/mobileApp'), 'Mobile App');
  assert.equal(resolveProject(HOME).root, null);
});
