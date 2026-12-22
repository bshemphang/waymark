// Tests for the Waymark last selected project in Forge storage.
// Run with: node --test src/resolvers/last-project.test.mjs
// No Forge runtime needed. The store is a fake in-memory map.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const lastProject = require('./last-project.js');
const {
  getLastProject, setLastProject, lastProjectKey, cleanKey,
} = lastProject;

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

test('lastProjectKey names the user in the key', () => {
  assert.equal(lastProjectKey('abc123'), 'waymark:last-project:abc123');
});

test('cleanKey uppercases and trims, rejects bad keys', () => {
  assert.equal(cleanKey('kan'), 'KAN');
  assert.equal(cleanKey('  KAN  '), 'KAN');
  assert.equal(cleanKey(''), null);
  assert.equal(cleanKey('KAN-1'), null);
  assert.equal(cleanKey(null), null);
  assert.equal(cleanKey(42), null);
});

test('getLastProject returns no project with stored false when nothing is saved', async () => {
  const store = fakeStore();
  const saved = await getLastProject(store, 'user-1');
  assert.equal(saved.accountId, 'user-1');
  assert.equal(saved.projectKey, null);
  assert.equal(saved.stored, false);
});

test('setLastProject round trips one project per user', async () => {
  const store = fakeStore();
  const saved = await setLastProject(store, 'user-1', 'kan');
  assert.equal(saved.stored, true);
  assert.equal(saved.accountId, 'user-1');
  assert.equal(saved.projectKey, 'KAN');
  const read = await getLastProject(store, 'user-1');
  assert.equal(read.projectKey, 'KAN');
  assert.equal(read.stored, true);
  const other = await getLastProject(store, 'user-2');
  assert.equal(other.projectKey, null);
  assert.equal(other.stored, false);
});

test('setLastProject overwrites the previous pick', async () => {
  const store = fakeStore();
  await setLastProject(store, 'user-1', 'KAN');
  await setLastProject(store, 'user-1', 'WAY');
  const read = await getLastProject(store, 'user-1');
  assert.equal(read.projectKey, 'WAY');
});

test('setLastProject rejects a missing accountId or a bad project key', async () => {
  const store = fakeStore();
  const noUser = await setLastProject(store, '', 'KAN');
  assert.equal(noUser.stored, false);
  assert.equal(noUser.projectKey, 'KAN');
  const noKey = await setLastProject(store, 'user-1', 'KAN-1');
  assert.equal(noKey.stored, false);
  assert.equal(noKey.projectKey, null);
  assert.equal(store.data.size, 0);
});

test('getLastProject ignores a stored value with a bad project key', async () => {
  const store = fakeStore();
  await store.set('waymark:last-project:user-1', { projectKey: 'KAN-1' });
  const read = await getLastProject(store, 'user-1');
  assert.equal(read.projectKey, null);
  assert.equal(read.stored, false);
});

test('getLastProject and setLastProject never throw when storage is down', async () => {
  const store = throwingStore();
  const read = await getLastProject(store, 'user-1');
  assert.equal(read.projectKey, null);
  assert.equal(read.stored, false);
  const saved = await setLastProject(store, 'user-1', 'KAN');
  assert.equal(saved.stored, false);
  assert.equal(saved.projectKey, 'KAN');
});
