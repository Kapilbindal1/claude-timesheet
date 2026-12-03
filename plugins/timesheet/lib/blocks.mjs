import crypto from 'node:crypto';
import { localDate, nextLocalMidnight, startOfLocalDay } from './time.mjs';
import { isClaudeNotesDir } from './project.mjs';

export const DEFAULT_IDLE_MS = 10 * 60 * 1000;

// Prompts Claude Code sends by itself (a background agent or task reporting back), not typed by the user.
const AUTO_RE = /^\s*(?:<agent-message\b|<task-notification\b|<system-reminder>|\[SYSTEM NOTIFICATION)/;
export const isAutoPrompt = (ev) => ev.a === 1 || AUTO_RE.test(ev.x || '');

export function blockId(session, start) {
  return 'b_' + crypto.createHash('sha1').update(`${session}:${start}`).digest('hex').slice(0, 12);
}

function sessionBlocks(events, idleMs, now) {
  const blocks = [];
  let block = null;
  let turn = null;
  let lastEnd = null;
  let lastProject = null;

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
    block = { session: b.session, project: b.project, name: b.name, start: ev.t, end: ev.t, prompts: [], turns: [], live: false };
    turn = { t: ev.t, text: prev.text, auto: prev.auto, cont: true, last: ev.t, end: ev.t, live: false, files: [] };
    block.turns.push(turn);
  };

  for (const ev of events) {
    switch (ev.e) {
      case 'prompt': {
        const inherit = lastProject && isClaudeNotesDir(ev.c);
        const project = inherit ? lastProject.id : ev.p;
        if (!inherit) lastProject = { id: ev.p, name: ev.n };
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
          block = { session: ev.s, project, name: inherit ? lastProject.name : ev.n, start: ev.t, end: ev.t, prompts: [], turns: [], live: false };
        }
        if (ev.n && !inherit) block.name = ev.n;
        const text = auto ? '' : ev.x || '';
        if (!auto) block.prompts.push({ t: ev.t, text });
        turn = { t: ev.t, text, auto, last: ev.t, end: ev.t, live: false, files: [], ...(ev.b ? { branch: ev.b } : {}) };
        block.turns.push(turn);
        break;
      }
      case 'beat':
        resume(ev);
        if (turn && ev.f && !turn.files.includes(ev.f) && turn.files.length < 12) turn.files.push(ev.f);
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

function splitAtMidnight(block) {
  const pieces = [];
  let start = block.start;
  while (start < block.end) {
    const end = Math.min(block.end, nextLocalMidnight(start));
    pieces.push({
      id: blockId(block.session, start),
      session: block.session,
      project: block.project,
      name: block.name,
      date: localDate(start),
      start,
      end,
      prompts: block.prompts.filter((p) => p.t >= start && (p.t < end || end === block.end)),
      live: block.live && end === block.end,
    });
    start = end;
  }
  return pieces;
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

export function deriveBlocks(events, { idleMs = DEFAULT_IDLE_MS, now = Date.now() } = {}) {
  return rawBlocks(events, idleMs, now).flatMap(splitAtMidnight).sort((a, b) => a.start - b.start);
}

export function segmentId(session, promptT, piece) {
  return 's_' + crypto.createHash('sha1').update(`${session}:${promptT}:${piece}`).digest('hex').slice(0, 12);
}

export function deriveSegments(events, { idleMs = DEFAULT_IDLE_MS, now = Date.now() } = {}) {
  const out = [];
  for (const block of rawBlocks(events, idleMs, now)) {
    block.turns.forEach((turn, i) => {
      let start = i === 0 ? turn.t : block.turns[i - 1].end;
      const end = turn.end;
      let piece = 0;
      while (start < end) {
        const cut = Math.min(end, nextLocalMidnight(start));
        out.push({
          id: segmentId(block.session, turn.t, piece),
          session: block.session,
          project: block.project,
          name: block.name,
          date: localDate(start),
          start,
          end: cut,
          prompt: turn.text,
          reply: turn.reply || '',
          files: turn.files || [],
          ...(turn.branch ? { branch: turn.branch } : {}),
          auto: Boolean(turn.auto),
          cont: Boolean(turn.cont),
          promptAt: turn.t,
          blockId: blockId(block.session, Math.max(block.start, startOfLocalDay(start))),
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
