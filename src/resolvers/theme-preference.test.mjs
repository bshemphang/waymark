// Tests for the theme preference: read and write, unknown values
// rejected, manual choice wins over Jira, and safe behaviour when
// storage throws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  getThemePreference,
  setThemePreference,
  effectiveTheme,
  cleanTheme,
} = require('./theme-preference.js');

function fakeStore(initial) {
  const data = new Map(Object.entries(initial || {}));
  return {
    data,
    async get(key) { return data.get(key); },
    async set(key, value) { data.set(key, value); },
  };
}

test('write then read returns the stored theme', async () => {
  const store = fakeStore();
  const saved = await setThemePreference(store, 'user-1', 'dark');
  assert.deepEqual(saved, { accountId: 'user-1', theme: 'dark', stored: true });
  const read = await getThemePreference(store, 'user-1');
  assert.deepEqual(read, { accountId: 'user-1', theme: 'dark', stored: true });
});

test('missing preference reads as auto with stored false', async () => {
  const read = await getThemePreference(fakeStore(), 'user-1');
  assert.deepEqual(read, { accountId: 'user-1', theme: 'auto', stored: false });
});

test('unknown theme values are rejected and nothing is written', async () => {
  const store = fakeStore();
  const saved = await setThemePreference(store, 'user-1', 'purple');
  assert.equal(saved.stored, false);
  assert.equal(saved.theme, 'auto');
  assert.equal(store.data.size, 0);
  const read = await getThemePreference(store, 'user-1');
  assert.equal(read.theme, 'auto');
});

test('cleanTheme trims and lowercases, rejects junk', () => {
  assert.equal(cleanTheme(' Dark '), 'dark');
  assert.equal(cleanTheme('LIGHT'), 'light');
  assert.equal(cleanTheme('auto'), 'auto');
  assert.equal(cleanTheme('sepia'), null);
  assert.equal(cleanTheme(null), null);
  assert.equal(cleanTheme(3), null);
});

test('effectiveTheme: manual wins, auto follows Jira, unknown falls back to light', () => {
  assert.equal(effectiveTheme('dark', 'light'), 'dark');
  assert.equal(effectiveTheme('light', 'dark'), 'light');
  assert.equal(effectiveTheme('auto', 'dark'), 'dark');
  assert.equal(effectiveTheme('auto', 'light'), 'light');
  assert.equal(effectiveTheme('auto', null), 'light');
  assert.equal(effectiveTheme(null, null), 'light');
});

test('storage throwing never throws, reads fall back to auto', async () => {
  const broken = {
    async get() { throw new Error('storage down'); },
    async set() { throw new Error('storage down'); },
  };
  const read = await getThemePreference(broken, 'user-1');
  assert.equal(read.theme, 'auto');
  assert.equal(read.stored, false);
  const saved = await setThemePreference(broken, 'user-1', 'dark');
  assert.equal(saved.stored, false);
});
