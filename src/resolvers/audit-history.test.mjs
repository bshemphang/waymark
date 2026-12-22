// Tests for audit history: run recording, the 20-run cap, trend
// between the last two runs, and safe behaviour when storage throws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  getAuditHistory,
  recordAuditRun,
  clearAuditHistory,
  dedupeConsecutiveRuns,
  healthTrend,
  cleanRuns,
  MAX_RUNS,
} = require('./audit-history.js');

function fakeStore(initial) {
  const data = new Map(Object.entries(initial || {}));
  return {
    data,
    async get(key) { return data.get(key); },
    async set(key, value) { data.set(key, value); },
  };
}

const RUN = { at: '2026-12-04T00:00:00.000Z', projectKey: 'KAN', health: 56, openFindings: 9 };

test('record then read returns the run, newest last', async () => {
  const store = fakeStore();
  const saved = await recordAuditRun(store, 'KAN', RUN);
  assert.equal(saved.stored, true);
  assert.equal(saved.runs.length, 1);
  assert.equal(saved.runs[0].health, 56);
  const read = await getAuditHistory(store, 'KAN');
  assert.equal(read.stored, true);
  assert.equal(read.runs.length, 1);
  assert.equal(read.runs[0].openFindings, 9);
});

test('missing history reads as empty with stored false', async () => {
  const read = await getAuditHistory(fakeStore(), 'KAN');
  assert.deepEqual(read.runs, []);
  assert.equal(read.stored, false);
});

test('a second run with the same timestamp replaces the first', async () => {
  const store = fakeStore();
  await recordAuditRun(store, 'KAN', RUN);
  const saved = await recordAuditRun(store, 'KAN', { ...RUN, health: 80 });
  assert.equal(saved.runs.length, 1);
  assert.equal(saved.runs[0].health, 80);
});

test('an identical consecutive run is not appended: two loads, one row', async () => {
  const store = fakeStore();
  const first = await recordAuditRun(store, 'KAN', RUN);
  assert.equal(first.runs.length, 1);
  // A second page load re-runs the same audit and records the same
  // numbers. The list must not grow with a row the reader cannot
  // tell apart from the previous one.
  const second = await recordAuditRun(store, 'KAN', { ...RUN, at: '2026-12-04T01:00:00.000Z' });
  assert.equal(second.deduped, true);
  assert.equal(second.runs.length, 1);
  const read = await getAuditHistory(store, 'KAN');
  assert.equal(read.runs.length, 1);
});

test('a run with different numbers after an identical one does append', async () => {
  const store = fakeStore();
  await recordAuditRun(store, 'KAN', RUN);
  await recordAuditRun(store, 'KAN', { ...RUN, at: '2026-12-04T01:00:00.000Z' });
  const saved = await recordAuditRun(store, 'KAN', { ...RUN, at: '2026-12-04T02:00:00.000Z', health: 64, openFindings: 7 });
  assert.equal(saved.deduped, undefined);
  assert.equal(saved.runs.length, 2);
  assert.equal(saved.runs[1].health, 64);
  // And the same numbers again after a different run are a new row,
  // because they are no longer consecutive duplicates.
  const again = await recordAuditRun(store, 'KAN', { ...RUN, at: '2026-12-04T03:00:00.000Z' });
  assert.equal(again.runs.length, 3);
});

test('history caps at MAX_RUNS, oldest first out', async () => {
  const store = fakeStore();
  for (let i = 0; i < MAX_RUNS + 5; i += 1) {
    const at = '2026-12-04T00:' + String(i).padStart(2, '0') + ':00.000Z';
    await recordAuditRun(store, 'KAN', { at, projectKey: 'KAN', health: i, openFindings: i });
  }
  const read = await getAuditHistory(store, 'KAN');
  assert.equal(read.runs.length, MAX_RUNS);
  assert.equal(read.runs[0].health, 5);
  assert.equal(read.runs[read.runs.length - 1].health, MAX_RUNS + 4);
});

test('malformed runs are dropped, good runs kept', () => {
  const cleaned = cleanRuns([
    { at: '2026-12-04T00:00:00.000Z', projectKey: 'KAN', health: 56, openFindings: 9 },
    { at: '2026-12-04T00:01:00.000Z', projectKey: 'KAN', health: 'high', openFindings: 9 },
    null,
    { projectKey: 'KAN', health: 56, openFindings: 9 },
  ]);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].health, 56);
});

test('healthTrend reports up, down, flat, and null for one run', () => {
  assert.deepEqual(
    healthTrend([{ health: 50 }, { health: 56 }]),
    { direction: 'up', delta: 6, previous: 50, latest: 56 },
  );
  assert.deepEqual(
    healthTrend([{ health: 56 }, { health: 50 }]),
    { direction: 'down', delta: -6, previous: 56, latest: 50 },
  );
  assert.deepEqual(
    healthTrend([{ health: 56 }, { health: 56 }]),
    { direction: 'flat', delta: 0, previous: 56, latest: 56 },
  );
  assert.equal(healthTrend([{ health: 56 }]), null);
  assert.equal(healthTrend([]), null);
});

test('a run with no numbers is rejected with stored false', async () => {
  const saved = await recordAuditRun(fakeStore(), 'KAN', { at: '2026-12-04T00:00:00.000Z', projectKey: 'KAN' });
  assert.equal(saved.stored, false);
  assert.deepEqual(saved.runs, []);
});

test('storage throwing never throws, reads fall back to empty', async () => {
  const broken = {
    async get() { throw new Error('storage down'); },
    async set() { throw new Error('storage down'); },
  };
  const read = await getAuditHistory(broken, 'KAN');
  assert.deepEqual(read.runs, []);
  assert.equal(read.stored, false);
  const saved = await recordAuditRun(broken, 'KAN', RUN);
  assert.equal(saved.stored, false);
});

test('getAuditHistory collapses consecutive duplicates recorded before the write dedupe', async () => {
  // Five rows as the live list grew before the fix: the same numbers
  // repeated on consecutive loads. The read collapses them without
  // rewriting storage, so the display is clean on the next load.
  const store = fakeStore({
    'waymark:audit-history:KAN': {
      runs: [
        { at: '2026-12-04T01:08:00.000Z', projectKey: 'KAN', health: 100, openFindings: 0 },
        { at: '2026-12-04T01:09:00.000Z', projectKey: 'KAN', health: 100, openFindings: 0 },
        { at: '2026-12-04T01:14:00.000Z', projectKey: 'KAN', health: 100, openFindings: 0 },
        { at: '2026-12-04T01:14:00.000Z', projectKey: 'KAN', health: 100, openFindings: 0 },
        { at: '2026-12-04T01:19:00.000Z', projectKey: 'KAN', health: 100, openFindings: 0 },
      ],
    },
  });
  const read = await getAuditHistory(store, 'KAN');
  assert.equal(read.runs.length, 1);
  assert.equal(read.runs[0].health, 100);
  // A different run between two identical ones keeps both identical
  // rows, because they are no longer consecutive duplicates.
  const mixed = dedupeConsecutiveRuns([
    { at: 'a', health: 100, openFindings: 0 },
    { at: 'b', health: 64, openFindings: 7 },
    { at: 'c', health: 100, openFindings: 0 },
  ]);
  assert.equal(mixed.length, 3);
  assert.deepEqual(dedupeConsecutiveRuns([]), []);
  assert.deepEqual(dedupeConsecutiveRuns(null), []);
});

test('clearAuditHistory wipes the list, and never throws when storage is down', async () => {
  const store = fakeStore();
  await recordAuditRun(store, 'KAN', RUN);
  const cleared = await clearAuditHistory(store, 'KAN');
  assert.equal(cleared.stored, true);
  assert.deepEqual(cleared.runs, []);
  const read = await getAuditHistory(store, 'KAN');
  assert.deepEqual(read.runs, []);
  const broken = {
    async get() { throw new Error('storage down'); },
    async set() { throw new Error('storage down'); },
  };
  const failed = await clearAuditHistory(broken, 'KAN');
  assert.equal(failed.stored, false);
  assert.deepEqual(failed.runs, []);
});
