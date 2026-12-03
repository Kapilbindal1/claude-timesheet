import fs from 'node:fs';
import path from 'node:path';
import { ensurePrivateDir } from './paths.mjs';

const STATE_DEFAULTS = {
  tracking: false,
  ignored: [],
  renames: {},
  aliases: {},
  settings: { idleMinutes: 10, autoHours: 24 },
};

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

export function writeJsonAtomic(file, obj) {
  ensurePrivateDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (err) {
      if (i >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) {
        try { fs.unlinkSync(tmp); } catch {}
        throw err;
      }
      const until = Date.now() + 20 * (i + 1);
      while (Date.now() < until) {}
    }
  }
}

export function readState(dataDir) {
  const s = readJson(path.join(dataDir, 'state.json')) || {};
  return {
    ...STATE_DEFAULTS,
    ...s,
    ignored: Array.isArray(s.ignored) ? s.ignored : [],
    renames: s.renames && typeof s.renames === 'object' ? s.renames : {},
    aliases: s.aliases && typeof s.aliases === 'object' ? s.aliases : {},
    parked: s.parked && typeof s.parked === 'object' ? s.parked : {},
    settings: { ...STATE_DEFAULTS.settings, ...(s.settings || {}) },
  };
}

export const isPaused = (state, now = Date.now()) => Boolean(state.paused) && (!state.paused.until || now < state.paused.until);

export function updateState(dataDir, mutate) {
  const state = readState(dataDir);
  mutate(state);
  writeJsonAtomic(path.join(dataDir, 'state.json'), state);
  return state;
}

export function readSubmitted(dataDir) {
  const s = readJson(path.join(dataDir, 'submitted.json')) || {};
  return {
    segments: s.segments && typeof s.segments === 'object' ? s.segments : {},
    entries: Array.isArray(s.entries) ? s.entries : [],
  };
}

export function readFeatures(dataDir) {
  const s = readJson(path.join(dataDir, 'features.json')) || {};
  return s.features && typeof s.features === 'object' ? s.features : {};
}

export function readDraft(dataDir) {
  return readJson(path.join(dataDir, 'review.json'));
}

export function writeDraft(dataDir, draft) {
  writeJsonAtomic(path.join(dataDir, 'review.json'), draft);
}
