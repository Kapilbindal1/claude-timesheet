import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveBlocks, duration } from '../plugins/timesheet/lib/blocks.mjs';

const MIN = 60000;
const base = new Date(2026, 11, 2, 10, 0, 0).getTime();
const at = (m) => base + m * MIN;
const ev = (e, m, extra = {}) => ({ v: 1, t: at(m), e, s: 's1', p: 'proj', n: 'proj', ...extra });
const far = at(24 * 60 * 3);

test('a 30-minute Claude run counts in full', () => {
  const blocks = deriveBlocks([ev('prompt', 0), ev('beat', 10), ev('beat', 29), ev('stop', 30)], { now: far });
  assert.equal(blocks.length, 1);
  assert.equal(duration(blocks[0]), 30 * MIN);
});

test('a 30-minute break between prompts is excluded and starts a new block', () => {
  const blocks = deriveBlocks([ev('prompt', 0), ev('stop', 5), ev('prompt', 35), ev('stop', 40)], { now: far });
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks.map(duration), [5 * MIN, 5 * MIN]);
});

test('a gap at or under the idle threshold counts', () => {
  const blocks = deriveBlocks([ev('prompt', 0), ev('stop', 5), ev('prompt', 15), ev('stop', 20)], { now: far });
  assert.equal(blocks.length, 1);
  assert.equal(duration(blocks[0]), 20 * MIN);
});

test('idle threshold is configurable', () => {
  const blocks = deriveBlocks([ev('prompt', 0), ev('stop', 5), ev('prompt', 15), ev('stop', 20)], { now: far, idleMs: 5 * MIN });
  assert.equal(blocks.length, 2);
});

test('a turn without Stop ends at its last heartbeat', () => {
  const blocks = deriveBlocks([ev('prompt', 0), ev('beat', 7), ev('prompt', 60), ev('stop', 62)], { now: far });
  assert.deepEqual(blocks.map(duration), [7 * MIN, 2 * MIN]);
});

test('interrupted turn followed quickly by a new prompt stays one block', () => {
  const blocks = deriveBlocks([ev('prompt', 0), ev('beat', 4), ev('prompt', 6), ev('stop', 9)], { now: far });
  assert.equal(blocks.length, 1);
  assert.equal(duration(blocks[0]), 9 * MIN);
});

test('session end closes the open turn at the last heartbeat', () => {
  const blocks = deriveBlocks([ev('prompt', 0), ev('beat', 3), ev('end', 50), ev('prompt', 52), ev('stop', 53)], { now: far });
  assert.deepEqual(blocks.map(duration), [3 * MIN, 1 * MIN]);
});

test('a block crossing midnight is split with each piece on its own date', () => {
  const late = new Date(2026, 11, 2, 23, 50).getTime();
  const e = (k, t) => ({ v: 1, t, e: k, s: 's1', p: 'proj' });
  const blocks = deriveBlocks([e('prompt', late), e('stop', late + 20 * MIN)], { now: far });
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks.map((b) => b.date), ['2026-12-02', '2026-12-03']);
  assert.deepEqual(blocks.map(duration), [10 * MIN, 10 * MIN]);
  assert.notEqual(blocks[0].id, blocks[1].id);
});

test('a project change in the same session starts a new block', () => {
  const blocks = deriveBlocks([ev('prompt', 0), ev('stop', 2), ev('prompt', 3, { p: 'other' }), ev('stop', 5, { p: 'other' })], { now: far });
  assert.deepEqual(blocks.map((b) => b.project), ['proj', 'other']);
});

test('sessions are independent and may overlap', () => {
  const blocks = deriveBlocks([
    ev('prompt', 0), ev('stop', 10),
    ev('prompt', 2, { s: 's2' }), ev('stop', 8, { s: 's2' }),
  ], { now: far });
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks.map(duration), [10 * MIN, 6 * MIN]);
});

test('an in-progress turn runs to now while recent', () => {
  const blocks = deriveBlocks([ev('prompt', 0), ev('beat', 3)], { now: at(5) });
  assert.equal(duration(blocks[0]), 5 * MIN);
  assert.equal(blocks[0].live, true);
});

test('block ids are stable when more events arrive later', () => {
  const first = deriveBlocks([ev('prompt', 0), ev('stop', 5)], { now: far });
  const later = deriveBlocks([ev('prompt', 0), ev('stop', 5), ev('prompt', 8), ev('stop', 9)], { now: far });
  assert.equal(first[0].id, later[0].id);
});

test('stops and heartbeats without a prompt are ignored', () => {
  assert.equal(deriveBlocks([ev('beat', 1), ev('stop', 2)], { now: far }).length, 0);
});
