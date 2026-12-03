import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveDataDir, lockDownDataDir, logError } from '../lib/paths.mjs';
import { updateState } from '../lib/store.mjs';
import { buildStatus } from '../lib/report.mjs';
import { resolveProject } from '../lib/project.mjs';
import { readState } from '../lib/store.mjs';
import { pendingSegments, suggestProjectName } from '../lib/review.mjs';
import { inspectStatusline, installStatusline, syncStatuslineFiles, allowOwnTools } from '../lib/user-settings.mjs';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data') args.data = argv[++i];
    else args._.push(argv[i]);
  }
  return args;
}

const commands = {
  start(dataDir) {
    lockDownDataDir(dataDir);
    updateState(dataDir, (s) => { s.tracking = true; });
    return [
      ...statuslineStep(dataDir),
      'Timesheet tracking is ON.',
      'Every Claude Code session on this computer is now tracked, in any project that is not ignored.',
      'It stays on across windows, restarts and days until you run /timesheet:stop.',
      '',
      buildStatus(dataDir),
    ].join('\n');
  },
  off(dataDir) {
    updateState(dataDir, (s) => { s.tracking = false; });
    return 'Timesheet tracking is OFF.';
  },
  ignore(dataDir, args) {
    const p = resolveProject(args._[1] || process.cwd());
    const name = readState(dataDir).renames[p.id] || suggestProjectName(p.name);
    if (readState(dataDir).ignored.includes(p.id)) return `${name} is already ignored. Run /timesheet:unignore here to track it again.`;
    updateState(dataDir, (s) => { s.ignored.push(p.id); });
    return [
      `Ignored: ${name} (${p.id}).`,
      'Work in this project is no longer tracked, on any session on this computer.',
      'Earlier work here that was not submitted is left out of reviews (kept for 30 days in case you change your mind).',
      'Run /timesheet:unignore in this project to track it again.',
    ].join('\n');
  },
  unignore(dataDir, args) {
    const p = resolveProject(args._[1] || process.cwd());
    const name = readState(dataDir).renames[p.id] || suggestProjectName(p.name);
    if (!readState(dataDir).ignored.includes(p.id)) return `${name} is not ignored; it is tracked whenever tracking is on.`;
    updateState(dataDir, (s) => { s.ignored = s.ignored.filter((x) => x !== p.id); });
    const back = pendingSegments(dataDir).filter((s) => s.project === p.id).length;
    return [
      `Tracking ${name} again.`,
      back ? 'Earlier work here that was not submitted will show up in your next /timesheet:submit.' : '',
    ].filter(Boolean).join('\n');
  },
  status(dataDir) {
    return buildStatus(dataDir);
  },
  instructions(dataDir, args) {
    const name = args._[1];
    if (!/^[a-z]+$/.test(name || '')) throw new Error('Use: instructions <skill>');
    const text = fs.readFileSync(fileURLToPath(new URL(`../skills/${name}/SKILL.md`, import.meta.url)), 'utf8');
    return text.replace(/\r\n/g, '\n').replace(/^---[\s\S]*?\n---\n/, '').trim();
  },
  statusline(dataDir, args) {
    const mode = args._[1];
    if (mode === 'skip') return 'Kept your current status line. Timesheet will not show there.';
    if (mode !== 'combine' && mode !== 'replace') throw new Error('Use: statusline combine|replace|skip');
    installStatusline(dataDir, mode);
    return mode === 'combine'
      ? 'Status line updated: your current status line now shows "Timesheet active" next to it.'
      : 'Status line updated: it now shows whether Timesheet is active.';
  },
};

function statuslineStep(dataDir) {
  const out = [];
  try {
    const found = inspectStatusline(dataDir);
    if (found.kind === 'ours') syncStatuslineFiles(dataDir);
    else if (found.kind === 'none') {
      installStatusline(dataDir, 'replace');
      out.push('Status line: the bottom of Claude Code now shows whether Timesheet is active.');
    } else {
      installStatusline(dataDir, 'combine');
      out.push('Status line: "● Timesheet active" was added to the end of your existing status line.');
    }
  } catch (err) {
    logError(dataDir, 'statusline', err);
    out.push(`Status line not installed: ${err.message}`);
  }
  try {
    if (allowOwnTools()) out.push('Permissions: Timesheet\'s own tools are allowed, so review and submit run without extra prompts.');
  } catch (err) {
    logError(dataDir, 'permissions', err);
  }
  if (out.length) out.push('');
  return out;
}

const args = parseArgs(process.argv.slice(2));
const name = args._[0];
let dataDir;
try {
  dataDir = resolveDataDir(args.data);
  if (!commands[name]) throw new Error(`Unknown command: ${name || '(none)'}`);
  process.stdout.write(commands[name](dataDir, args) + '\n');
} catch (err) {
  if (dataDir) logError(dataDir, `cli ${name}`, err);
  process.stdout.write(`Timesheet error: ${err.message}\n`);
  process.exitCode = 1;
}
