import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { redact, cleanTitle, cleanDescription, cleanListTitle } from './redact.mjs';
import { projectName } from './project.mjs';
import { localTime, shiftDate } from './time.mjs';

const PROMPT_CHARS = 300;
const REPLY_CHARS = 240;
const FILES_MAX = 6;
const RECENT_DAYS = 14;
const PAGE_CHARS = 40000;
export const MODEL = 'sonnet';
export const TYPES = { feature: 'Feature', fix: 'Bug fix', enhancement: 'Enhancement', other: 'Other' };

const newFeatureId = () => 'f_' + crypto.randomBytes(6).toString('hex');
const oneLine = (t, max) => redact(t).replace(/\s+/g, ' ').trim().slice(0, max);

function promptText(s) {
  const text = oneLine(s.prompt, PROMPT_CHARS);
  const shown = text || (s.auto ? '(no prompt typed: Claude carried on after a background task)' : '');
  return s.cont ? `(continued after a long wait) ${shown}` : shown;
}

// Everything one grouping run needs: the pending segments, the projects (under short keys, so
// folder paths are not repeated in every answer) and the features that can be continued.
export function makeContext(segments, { features, knownRoots, today }) {
  const roots = [...new Set([...knownRoots, ...segments.map((s) => s.project).filter(Boolean)])].sort();
  const cutoff = shiftDate(today, -RECENT_DAYS);
  return {
    segs: Object.fromEntries(segments.map((s) => [s.id, s])),
    keyOf: new Map(roots.map((r, i) => [r, `P${i + 1}`])),
    rootOf: new Map(roots.map((r, i) => [`P${i + 1}`, r])),
    features: Object.fromEntries(Object.values(features).filter((f) => (f.lastDate || '') >= cutoff).map((f) => [f.id, { ...f }])),
    assign: {},
    personal: new Set(),
    described: new Set(),
    retitled: new Set(),
    unmatched: [],
  };
}

// Pages small enough for one run. A project's segments stay in time order.
export function makePages(ctx) {
  const list = Object.values(ctx.segs).sort((a, b) => (a.project || '~').localeCompare(b.project || '~') || a.start - b.start);
  const pages = [];
  let size = PAGE_CHARS;
  for (const s of list) {
    const cost = Math.min(s.prompt.length, PROMPT_CHARS) + Math.min((s.reply || '').length, REPLY_CHARS) + (s.files || []).join(' ').length + 140;
    if (size + cost > PAGE_CHARS) { pages.push([]); size = 0; }
    pages[pages.length - 1].push(s.id);
    size += cost;
  }
  return pages;
}

const shortFolder = (root) => {
  const home = os.homedir();
  return root.startsWith(home) ? `~${root.slice(home.length)}` : root;
};

export function pageInput(ctx, ids) {
  const labels = new Map();
  const view = (s) => {
    if (!labels.has(s.session)) labels.set(s.session, `S${labels.size + 1}`);
    return {
      id: s.id,
      session: labels.get(s.session),
      date: s.date,
      start: localTime(s.start),
      minutes: Math.max(1, Math.round((s.end - s.start) / 60000)),
      prompt: promptText(s),
      ...(s.reply ? { reply: oneLine(s.reply, REPLY_CHARS) } : {}),
      ...(s.files?.length ? { files: s.files.slice(0, FILES_MAX) } : {}),
      ...(s.branch ? { branch: s.branch } : {}),
    };
  };
  const segs = ids.map((id) => ctx.segs[id]).sort((a, b) => a.start - b.start);
  const featuresOf = (root) => Object.values(ctx.features).filter((f) => f.project === root);
  const here = [...new Set(segs.map((s) => s.project).filter(Boolean))];
  const head = (root) => ({ project: ctx.keyOf.get(root), name: projectName(root), folder: shortFolder(root) });
  return {
    projects: here.map((root) => ({
      ...head(root),
      features: featuresOf(root).map((f) => ({ id: f.id, title: f.title, description: f.description, lastDate: f.lastDate, ...(f.small ? { small: true } : {}) })),
      segments: segs.filter((s) => s.project === root).map(view),
    })),
    unassigned: segs.filter((s) => !s.project).map(view),
    otherProjects: [...ctx.keyOf.keys()].filter((r) => !here.includes(r)).map((root) => ({
      ...head(root),
      features: featuresOf(root).map((f) => ({ id: f.id, title: f.title })),
    })),
  };
}

const fallbackTitle = (prompt) => cleanTitle(prompt || '') || 'Untitled work';

// Takes the model's grouping for one page. Anything it left out of a project gets a plain entry per
// session and day, so tracked project work is never dropped; unassigned talk it left out is kept
// out of every timesheet and listed as unmatched.
export function applyPage(ctx, ids, out) {
  const open = new Set(ids);
  for (const p of Array.isArray(out?.projects) ? out.projects : []) {
    const root = ctx.rootOf.get(String(p?.project));
    if (!root) continue;
    for (const f of Array.isArray(p.features) ? p.features : []) {
      const mine = (Array.isArray(f?.segments) ? f.segments : []).filter((id) => open.has(id) && !ctx.assign[id]);
      if (!mine.length) continue;
      // small: the one entry that collects a project's unrelated small tasks of a day. Its title
      // lists them, so it is written again each time a task joins.
      const small = f.small === true && f.personal !== true;
      const title = small ? cleanListTitle(f.title) : cleanTitle(f.title);
      const prior = ctx.features[f.feature];
      const reuse = prior && prior.project === root && Boolean(prior.small) === small ? prior : null;
      const twin = reuse || !title || small ? null : Object.values(ctx.features).find((x) => x.project === root && String(x.title).trim().toLowerCase() === title.toLowerCase());
      const feat = reuse || twin || { id: newFeatureId(), project: root, title: title || fallbackTitle(ctx.segs[mine[0]].prompt), description: '', type: TYPES.other, ...(small ? { small: true } : {}) };
      ctx.features[feat.id] = feat;
      if (small && reuse && title) { feat.title = title; ctx.retitled.add(feat.id); }
      const description = cleanDescription(f.description);
      if (description) { feat.description = description; ctx.described.add(feat.id); }
      if (TYPES[f.type] && (!reuse && !twin || !feat.type)) feat.type = TYPES[f.type];
      if (f.personal === true) ctx.personal.add(feat.id);
      for (const id of mine) { ctx.assign[id] = feat.id; open.delete(id); }
    }
  }
  const groups = new Map();
  for (const id of open) {
    const s = ctx.segs[id];
    if (!s.project) { ctx.unmatched.push(s); continue; }
    const key = `${s.project}|${s.session}|${s.date}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  for (const segs of groups.values()) {
    segs.sort((a, b) => a.start - b.start);
    const feat = { id: newFeatureId(), project: segs[0].project, title: fallbackTitle(segs.find((s) => s.prompt)?.prompt), description: '', type: TYPES.other };
    ctx.features[feat.id] = feat;
    for (const s of segs) ctx.assign[s.id] = feat.id;
  }
}

export function classifierPrompt(input) {
  const rules = fs.readFileSync(fileURLToPath(new URL('../prompts/classifier.md', import.meta.url)), 'utf8');
  return `${rules}\n## The work to group\n\n${JSON.stringify(input)}\n`;
}

function parseReply(stdout) {
  let text = stdout;
  try { const o = JSON.parse(stdout); if (typeof o?.result === 'string') text = o.result; } catch {}
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('The grouping run returned no JSON.');
  return JSON.parse(text.slice(a, b + 1));
}

// One grouping run: a Claude Code run of its own with no tools, no MCP servers and a one-line
// system prompt, so it costs little more than the text it reads and writes.
export function classifyWithClaude(input, { timeoutMs = 10 * 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    const q = (a) => (win ? `"${a}"` : a);
    const args = [
      '-p', '--model', MODEL, '--output-format', 'json', '--no-session-persistence',
      '--tools', q(''), '--strict-mcp-config', '--disable-slash-commands',
      '--system-prompt', q('You group tracked work into timesheet entries and reply with JSON only.'),
    ];
    let child;
    try {
      child = spawn(process.env.TIMESHEET_CLAUDE_BIN || 'claude', args, {
        cwd: os.tmpdir(),
        env: { ...process.env, TIMESHEET_AUTO: '1' },
        shell: win,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('The grouping run took too long and was stopped.')); }, timeoutMs);
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-500); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) { reject(new Error(`Claude Code ended with code ${code}. ${stderr.trim() || stdout.slice(-300)}`)); return; }
      try { resolve(parseReply(stdout)); } catch (err) { reject(err); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(classifierPrompt(input));
  });
}
