import crypto from 'node:crypto';
import { localDate, nextLocalMidnight } from './time.mjs';
import { projectRoot } from './project.mjs';

export const DEFAULT_IDLE_MS = 10 * 60 * 1000;

// Prompts Claude Code sends by itself (a background agent or task reporting back), not typed by the user.
const AUTO_RE = /^\s*(?:<agent-message\b|<task-notification\b|<system-reminder>|\[SYSTEM NOTIFICATION)/;
export const isAutoPrompt = (ev) => ev.a === 1 || AUTO_RE.test(ev.x || '');

// The project of the folder a prompt was typed in ('' when that folder belongs to none). Older
// logs stored a repository id there, so their folder is looked up again.
const homes = new Map();
function homeOf(ev) {
  if (ev.v >= 2) return ev.p || '';
  if (!ev.c) return '';
  if (!homes.has(ev.c)) homes.set(ev.c, projectRoot(ev.c, ev.c) || '');
  return homes.get(ev.c);
}

// Which project each turn belongs to. Files decide: the project whose files were edited most, else
// read most. A turn that touched no project's files (plain talk) goes with the turn before it in the
// same stretch of work, else the one after it, else the folder the session is in.
function placeTurns(block) {
  for (const turn of block.turns) {
    const best = Object.entries(turn.dirs).sort((a, b) => b[1].edits - a[1].edits || b[1].touches - a[1].touches)[0];
    turn.project = best ? best[0] : null;
  }
  let last = null;
  for (const turn of block.turns) {
    if (turn.project) last = turn.project;
    else if (last) turn.project = last;
  }
  const first = block.turns.find((t) => t.project)?.project || null;
  for (const turn of block.turns) turn.project ||= first || turn.home || null;
}

function sessionBlocks(events, idleMs, now) {
  const blocks = [];
  let block = null;
  let turn = null;
  let lastEnd = null;

  const closeTurn = (end) => {
    turn.end = Math.max(turn.t, end);
    block.end = Math.max(block.end, end);
    lastEnd = block.end;
    turn = null;
  };
  const closeBlock = () => {
    if (block) blocks.push(block);
    block = null;
    lastEnd = null;
  };
  // Claude asked the user something (a permission prompt) and the answer took longer than the idle
  // threshold: the wait is not work. The turn ends where the wait began and carries on from the answer.
  const resume = (ev) => {
    if (!turn) return;
    const waitAt = turn.waitAt;
    turn.waitAt = null;
    if (!waitAt || ev.t - waitAt <= idleMs) return;
    const prev = turn;
    const b = block;
    closeTurn(waitAt);
    closeBlock();
    block = { session: b.session, project: b.project, start: ev.t, end: ev.t, prompts: [], turns: [], live: false };
    turn = { t: ev.t, text: prev.text, auto: prev.auto, cont: true, last: ev.t, end: ev.t, live: false, files: [], home: prev.home, dirs: {} };
    block.turns.push(turn);
  };

  for (const ev of events) {
    switch (ev.e) {
      case 'prompt': {
        const project = homeOf(ev);
        if (turn) closeTurn(turn.last);
        if (block && (project !== block.project || ev.t - lastEnd > idleMs)) closeBlock();
        const auto = isAutoPrompt(ev);
        if (auto && block && block.turns.length) {
          turn = block.turns[block.turns.length - 1];
          turn.last = ev.t;
          turn.waitAt = null;
          block.end = Math.max(block.end, ev.t);
          break;
        }
        if (!block) {
          block = { session: ev.s, project, start: ev.t, end: ev.t, prompts: [], turns: [], live: false };
        }
        const text = auto ? '' : ev.x || '';
        if (!auto) block.prompts.push({ t: ev.t, text });
        turn = { t: ev.t, text, auto, last: ev.t, end: ev.t, live: false, files: [], home: project, dirs: {}, ...(ev.b ? { branch: ev.b } : {}) };
        block.turns.push(turn);
        break;
      }
      case 'beat':
        resume(ev);
        if (turn) {
          const dir = ev.d !== undefined ? ev.d : turn.home;
          if (dir) {
            const seen = turn.dirs[dir] ||= { edits: 0, touches: 0, files: [] };
            seen.touches++;
            if (ev.w || (ev.f && ev.d === undefined)) seen.edits++;
            if (ev.f && !seen.files.includes(ev.f) && seen.files.length < 12) seen.files.push(ev.f);
          }
        }
        if (turn && ev.t >= turn.last) {
          turn.last = ev.t;
          block.end = Math.max(block.end, ev.t);
        }
        break;
      case 'wait':
        if (turn && ev.t >= turn.last) {
          turn.waitAt ??= ev.t;
          turn.last = ev.t;
          block.end = Math.max(block.end, ev.t);
        }
        break;
      case 'stop':
        resume(ev);
        if (turn) {
          if (ev.m) turn.reply = ev.m;
          closeTurn(Math.max(ev.t, turn.last));
        }
        break;
      case 'end':
        if (turn) closeTurn(turn.last);
        closeBlock();
        break;
    }
  }

  if (turn) {
    if (now - turn.last <= idleMs) {
      turn.end = Math.max(turn.t, now);
      turn.live = true;
      block.end = Math.max(block.end, now);
      block.live = true;
    } else {
      turn.end = turn.last;
      block.end = Math.max(block.end, turn.last);
    }
  }
  closeBlock();
  return blocks;
}

function rawBlocks(events, idleMs, now) {
  const bySession = new Map();
  for (const ev of events) {
    if (!bySession.has(ev.s)) bySession.set(ev.s, []);
    bySession.get(ev.s).push(ev);
  }
  const out = [];
  for (const list of bySession.values()) {
    list.sort((a, b) => a.t - b.t);
    out.push(...sessionBlocks(list, idleMs, now));
  }
  return out;
}

export function segmentId(session, promptT, piece) {
  return 's_' + crypto.createHash('sha1').update(`${session}:${promptT}:${piece}`).digest('hex').slice(0, 12);
}

export function deriveSegments(events, { idleMs = DEFAULT_IDLE_MS, now = Date.now() } = {}) {
  const out = [];
  for (const block of rawBlocks(events, idleMs, now)) {
    placeTurns(block);
    block.turns.forEach((turn, i) => {
      let start = i === 0 ? turn.t : block.turns[i - 1].end;
      const end = turn.end;
      let piece = 0;
      while (start < end) {
        const cut = Math.min(end, nextLocalMidnight(start));
        out.push({
          id: segmentId(block.session, turn.t, piece),
          session: block.session,
          project: turn.project,
          date: localDate(start),
          start,
          end: cut,
          prompt: turn.text,
          reply: turn.reply || '',
          files: turn.project ? turn.dirs[turn.project]?.files || [] : [],
          ...(turn.branch ? { branch: turn.branch } : {}),
          auto: Boolean(turn.auto),
          cont: Boolean(turn.cont),
          promptAt: turn.t,
          live: turn.live && cut === end,
        });
        start = cut;
        piece++;
      }
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

export const duration = (b) => b.end - b.start;
