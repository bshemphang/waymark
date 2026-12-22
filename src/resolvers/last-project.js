// Waymark last selected project in Forge storage.
// The full page has no context project, so it restores the last
// project this user picked, instead of opening on an empty picker.
// Keyed by the user's Atlassian accountId from the view context, so
// one user's pick never leaks into another user's page. The storage
// client is injected, so this module runs in plain Node with a fake
// store for tests and in the Forge runtime with the real storage API.
// Every function is safe when storage throws: reads fall back to no
// project and writes report stored false, never throw.

const PROJECT_KEY_RE = /^[A-Z0-9]+$/;

function lastProjectKey(accountId) {
  return 'waymark:last-project:' + accountId;
}

// Clean a stored or supplied project key. Same shape as the resolver
// gate in src/resolvers/source.js, so a key the resolver accepts is
// never rejected here.
function cleanKey(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toUpperCase();
  if (!key || !PROJECT_KEY_RE.test(key)) return null;
  return key;
}

// Read the last project for one user. Missing, unreadable, or
// malformed storage returns no project with stored false.
async function getLastProject(store, accountId) {
  const empty = { accountId: typeof accountId === 'string' ? accountId.trim() : null, projectKey: null, stored: false };
  if (typeof accountId !== 'string' || accountId.trim() === '') return empty;
  if (!store || typeof store.get !== 'function') return empty;
  try {
    const saved = await store.get(lastProjectKey(accountId.trim()));
    if (!saved || typeof saved !== 'object') return empty;
    const projectKey = cleanKey(saved.projectKey);
    if (!projectKey) return empty;
    return { accountId: accountId.trim(), projectKey, stored: true };
  } catch (err) {
    return empty;
  }
}

// Write the last project for one user. Returns the saved value with
// stored true, or the cleaned input with stored false when the write
// failed or the inputs were invalid. Never throws.
async function setLastProject(store, accountId, projectKey) {
  const cleaned = {
    accountId: typeof accountId === 'string' ? accountId.trim() : null,
    projectKey: cleanKey(projectKey),
    stored: false,
  };
  if (!cleaned.accountId || !cleaned.projectKey) return cleaned;
  if (!store || typeof store.set !== 'function') return cleaned;
  try {
    await store.set(lastProjectKey(cleaned.accountId), { projectKey: cleaned.projectKey });
    return { ...cleaned, stored: true };
  } catch (err) {
    return cleaned;
  }
}

module.exports = {
  getLastProject,
  setLastProject,
  lastProjectKey,
  cleanKey,
};
