// Tests for Waymark review state in Forge storage. Run with:
// node --test src/resolvers/review-state.test.mjs
// No Forge runtime needed. The store is a fake in-memory map.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const reviewState = require('./review-state.js');
const {
  getReviewState, setReviewState, toggleMark, findingId, stateKey, markIds,
} = reviewState;

const NOW = '2026-11-30T09:00:00.000Z';

function fakeStore() {
  const data = new Map();
  return {
    data,
    get: async (key) => data.get(key) || null,
    set: async (key, value) => { data.set(key, value); },
  };
}

function throwingStore() {
  return {
    get: async () => { throw new Error('storage down'); },
    set: async () => { throw new Error('storage down'); },
  };
}

test('stateKey names the project in the key', () => {
  assert.equal(stateKey('KAN'), 'waymark:review-state:KAN');
});

test('findingId is issue key plus kind', () => {
  assert.equal(findingId({ issueKey: 'KAN-1', kind: 'stale' }), 'KAN-1:stale');
});

test('getReviewState returns empty marks with stored false when nothing is saved', async () => {
  const store = fakeStore();
  const state = await getReviewState(store, 'KAN', NOW);
  assert.deepEqual(state.reviewed, []);
  assert.deepEqual(state.snoozed, []);
  assert.equal(state.stored, false);
});

test('setReviewState round trips marks with timestamps through the store', async () => {
  const store = fakeStore();
  const saved = await setReviewState(store, 'KAN', { reviewed: ['KAN-1:stale'], snoozed: ['KAN-2:orphaned'] }, NOW);
  assert.equal(saved.stored, true);
  assert.equal(saved.reviewed[0].id, 'KAN-1:stale');
  assert.equal(saved.reviewed[0].reviewedAt, NOW);
  assert.equal(saved.snoozed[0].id, 'KAN-2:orphaned');
  assert.ok(saved.snoozed[0].snoozedUntil > NOW);
  const read = await getReviewState(store, 'KAN', NOW);
  assert.deepEqual(markIds(read.reviewed), ['KAN-1:stale']);
  assert.deepEqual(markIds(read.snoozed), ['KAN-2:orphaned']);
  assert.equal(read.stored, true);
});

test('setReviewState cleans bad marks and caps the count', async () => {
  const store = fakeStore();
  const saved = await setReviewState(store, 'KAN', { reviewed: ['KAN-1:stale', 'KAN-1:stale', '', 42, null], snoozed: 'not-an-array' }, NOW);
  assert.deepEqual(markIds(saved.reviewed), ['KAN-1:stale']);
  assert.deepEqual(saved.snoozed, []);
});

test('getReviewState drops expired snoozes so old findings come back', async () => {
  const store = fakeStore();
  await store.set(stateKey('KAN'), {
    reviewed: [],
    snoozed: [
      { id: 'KAN-1:stale', snoozedUntil: '2026-11-20T09:00:00.000Z' },
      { id: 'KAN-2:orphaned', snoozedUntil: '2026-12-05T09:00:00.000Z' },
    ],
  });
  const state = await getReviewState(store, 'KAN', NOW);
  assert.deepEqual(markIds(state.snoozed), ['KAN-2:orphaned']);
});

test('getReviewState upgrades old string marks with a fresh timestamp', async () => {
  const store = fakeStore();
  await store.set(stateKey('KAN'), { reviewed: ['KAN-1:stale'], snoozed: [] });
  const state = await getReviewState(store, 'KAN', NOW);
  assert.equal(state.reviewed[0].id, 'KAN-1:stale');
  assert.equal(state.reviewed[0].reviewedAt, NOW);
});

test('toggleMark adds and removes a mark, and snoozes expire in 7 days', () => {
  const added = toggleMark([], 'KAN-1:stale', 'reviewed', NOW);
  assert.equal(added.length, 1);
  assert.equal(added[0].reviewedAt, NOW);
  const removed = toggleMark(added, 'KAN-1:stale', 'reviewed', NOW);
  assert.equal(removed.length, 0);
  const snoozed = toggleMark([], 'KAN-1:stale', 'snoozed', NOW);
  assert.equal(snoozed[0].snoozedUntil, '2026-12-07T09:00:00.000Z');
});

test('re-saving the same snooze ids keeps the original expiry', async () => {
  const store = fakeStore();
  const first = await setReviewState(store, 'KAN', { reviewed: [], snoozed: ['KAN-2:orphaned'] }, NOW);
  const expiry = first.snoozed[0].snoozedUntil;
  assert.equal(expiry, '2026-12-07T09:00:00.000Z');
  const later = '2026-12-02T09:00:00.000Z';
  const second = await setReviewState(store, 'KAN', { reviewed: [], snoozed: ['KAN-2:orphaned'] }, later);
  assert.equal(second.snoozed[0].snoozedUntil, expiry);
});

test('snooze then unsnooze returns the finding to open', async () => {
  const store = fakeStore();
  await setReviewState(store, 'KAN', { reviewed: [], snoozed: ['KAN-2:orphaned'] }, NOW);
  const unsnoozed = await setReviewState(store, 'KAN', { reviewed: [], snoozed: [] }, NOW);
  assert.deepEqual(unsnoozed.snoozed, []);
  const read = await getReviewState(store, 'KAN', NOW);
  assert.deepEqual(markIds(read.snoozed), []);
  assert.equal(read.stored, true);
});

test('a fresh snooze stamps a new 7-day expiry', async () => {
  const store = fakeStore();
  await setReviewState(store, 'KAN', { reviewed: [], snoozed: ['KAN-2:orphaned'] }, NOW);
  const later = '2026-12-02T09:00:00.000Z';
  const saved = await setReviewState(store, 'KAN', { reviewed: [], snoozed: ['KAN-2:orphaned', 'KAN-3:stale'] }, later);
  const byId = new Map(saved.snoozed.map((m) => [m.id, m]));
  assert.equal(byId.get('KAN-2:orphaned').snoozedUntil, '2026-12-07T09:00:00.000Z');
  assert.equal(byId.get('KAN-3:stale').snoozedUntil, '2026-12-09T09:00:00.000Z');
});

test('getReviewState falls back to empty when storage throws', async () => {
  const state = await getReviewState(throwingStore(), 'KAN', NOW);
  assert.deepEqual(state.reviewed, []);
  assert.equal(state.stored, false);
});

test('setReviewState reports stored false when storage throws, and never throws', async () => {
  const saved = await setReviewState(throwingStore(), 'KAN', { reviewed: ['KAN-1:stale'], snoozed: [] }, NOW);
  assert.equal(saved.stored, false);
  assert.deepEqual(markIds(saved.reviewed), ['KAN-1:stale']);
});

test('getReviewState falls back to empty when no store is wired', async () => {
  const state = await getReviewState(null, 'KAN', NOW);
  assert.deepEqual(state.reviewed, []);
  assert.equal(state.stored, false);
});
