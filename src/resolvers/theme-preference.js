// Waymark theme preference in Forge storage.
// One value per user: "light", "dark", or "auto" (follow Jira).
// A manual choice wins over the automatic theme until the user picks
// "auto" again. Stored under the account id, so each user keeps their
// own choice. The storage client is injected, so this module runs in
// plain Node with a fake store for tests and in the Forge runtime
// with the real storage API. Every function is safe when storage
// throws: reads fall back to auto and writes report stored false,
// never throw.

const THEMES = ['light', 'dark', 'auto'];

function themeKey(accountId) {
  return 'waymark:theme:' + accountId;
}

function cleanTheme(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return THEMES.includes(v) ? v : null;
}

// Read the stored theme for one user. Missing or unreadable storage
// returns "auto" with stored false.
async function getThemePreference(store, accountId) {
  const empty = { accountId, theme: 'auto', stored: false };
  if (!accountId || typeof accountId !== 'string') return empty;
  if (!store || typeof store.get !== 'function') return empty;
  try {
    const saved = await store.get(themeKey(accountId));
    if (!saved || typeof saved !== 'object') return empty;
    const theme = cleanTheme(saved.theme);
    if (!theme) return empty;
    return { accountId, theme, stored: true };
  } catch (err) {
    return empty;
  }
}

// Write the theme for one user. An unknown value is rejected with
// stored false and nothing written. Never throws.
async function setThemePreference(store, accountId, theme) {
  const clean = cleanTheme(theme);
  const cleaned = { accountId, theme: clean || 'auto', stored: false };
  if (!clean) return cleaned;
  if (!accountId || typeof accountId !== 'string') return cleaned;
  if (!store || typeof store.set !== 'function') return cleaned;
  try {
    await store.set(themeKey(accountId), { theme: clean });
    return { accountId, theme: clean, stored: true };
  } catch (err) {
    return cleaned;
  }
}

// Resolve the effective theme: a manual choice wins, "auto" follows
// the Jira color mode, and anything unknown falls back to light.
function effectiveTheme(preference, jiraColorMode) {
  if (preference === 'light' || preference === 'dark') return preference;
  if (jiraColorMode === 'dark' || jiraColorMode === 'light') return jiraColorMode;
  return 'light';
}

module.exports = {
  getThemePreference,
  setThemePreference,
  effectiveTheme,
  cleanTheme,
  themeKey,
  THEMES,
};
