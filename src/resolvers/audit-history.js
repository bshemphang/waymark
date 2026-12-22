// Waymark audit history in Forge storage.
// One small entry per audit run: when it ran, which project, the
// health score, and how many findings were open. The frontend shows
// the recent runs with a trend (health up, down, or flat since the
// previous run), so a team can see whether a project is getting
// cleaner or drifting further. History is capped at MAX_RUNS entries
// per project, oldest first out, so storage stays small. The storage
// client is injected, so this module runs in plain Node with a fake
// store for tests and in the Forge runtime with the real storage API.
// Every function is safe when storage throws: reads fall back to
// empty and writes report stored false, never throw.

const MAX_RUNS = 20;

function historyKey(projectKey) {
  return 'waymark:audit-history:' + projectKey;
}

function nowIso() {
  return new Date().toISOString();
}

// Clean one list of stored runs into entries with numbers, newest
// last. Malformed entries are dropped, so a bad write never breaks
// the history list.
function cleanRuns(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const at = typeof item.at === 'string' && item.at.trim() !== '' ? item.at : null;
    const projectKey = typeof item.projectKey === 'string' && item.projectKey.trim() !== ''
      ? item.projectKey.trim().toUpperCase() : null;
    const health = typeof item.health === 'number' && Number.isFinite(item.health) ? item.health : null;
    const openFindings = typeof item.openFindings === 'number' && Number.isFinite(item.openFindings)
      ? item.openFindings : null;
    if (!at || !projectKey || health === null || openFindings === null) continue;
    out.push({ at, projectKey, health, openFindings });
    if (out.length >= MAX_RUNS) break;
  }
  return out;
}

// Collapse consecutive runs with identical numbers into the first
// one. Runs recorded before the write-time dedupe existed can hold
// identical consecutive rows, and the list must not show a row the
// reader cannot tell apart from the previous one. Non-consecutive
// repeats stay: the same numbers after a different run are a new row.
function dedupeConsecutiveRuns(runs) {
  if (!Array.isArray(runs)) return [];
  const out = [];
  for (const run of runs) {
    const last = out[out.length - 1];
    if (last && last.health === run.health && last.openFindings === run.openFindings) continue;
    out.push(run);
  }
  return out;
}

// Read the stored runs for one project, oldest first. Missing or
// unreadable storage returns an empty list with stored false. The
// read applies the consecutive dedupe, so rows recorded before the
// write-time dedupe existed collapse on display without rewriting
// storage.
async function getAuditHistory(store, projectKey) {
  const empty = { projectKey, runs: [], stored: false };
  if (!store || typeof store.get !== 'function') return empty;
  try {
    const saved = await store.get(historyKey(projectKey));
    if (!saved || typeof saved !== 'object') return empty;
    return { projectKey, runs: dedupeConsecutiveRuns(cleanRuns(saved.runs)), stored: true };
  } catch (err) {
    return empty;
  }
}

// Clear every stored run for one project. The frontend offers this
// as a Clear history button, so a list grown by the old duplicate
// bug can be wiped in one click instead of living on as dead rows.
async function clearAuditHistory(store, projectKey) {
  const empty = { projectKey, runs: [], stored: false };
  if (!store || typeof store.set !== 'function') return empty;
  try {
    await store.set(historyKey(projectKey), { runs: [] });
    return { projectKey, runs: [], stored: true };
  } catch (err) {
    return empty;
  }
}

// Append one run and trim to the cap. A run with the same project and
// timestamp replaces the old one instead of duplicating it, so a
// double submit does not double count. A run identical to the last
// stored run (same health, same open count) is not appended at all:
// a page load that re-runs the same audit, or a Re-run with nothing
// changed, must not grow the list with a row the reader cannot tell
// apart from the previous one. Returns the stored list with
// stored true, or the cleaned input with stored false when the write
// failed. Never throws.
async function recordAuditRun(store, projectKey, run, now) {
  const at = (run && typeof run.at === 'string' && run.at.trim() !== '') ? run.at : (now || nowIso());
  const clean = cleanRuns([{
    at,
    projectKey,
    health: run ? run.health : null,
    openFindings: run ? run.openFindings : null,
  }]);
  if (clean.length === 0) return { projectKey, runs: [], stored: false };
  const entry = clean[0];
  const current = await getAuditHistory(store, projectKey);
  const last = current.runs[current.runs.length - 1];
  if (last && last.health === entry.health && last.openFindings === entry.openFindings) {
    return { projectKey, runs: current.runs, stored: true, deduped: true };
  }
  const runs = current.runs.filter((r) => r.at !== entry.at);
  runs.push(entry);
  const trimmed = runs.slice(-MAX_RUNS);
  if (!store || typeof store.set !== 'function') return { projectKey, runs: trimmed, stored: false };
  try {
    await store.set(historyKey(projectKey), { runs: trimmed });
    return { projectKey, runs: trimmed, stored: true };
  } catch (err) {
    return { projectKey, runs: trimmed, stored: false };
  }
}

// Trend between the last two runs: health up, down, or flat, with
// the point change. One run or fewer has no trend.
function healthTrend(runs) {
  if (!Array.isArray(runs) || runs.length < 2) return null;
  const prev = runs[runs.length - 2];
  const latest = runs[runs.length - 1];
  if (!prev || !latest) return null;
  const delta = latest.health - prev.health;
  const direction = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
  return { direction, delta, previous: prev.health, latest: latest.health };
}

module.exports = {
  getAuditHistory,
  recordAuditRun,
  clearAuditHistory,
  dedupeConsecutiveRuns,
  healthTrend,
  cleanRuns,
  historyKey,
  MAX_RUNS,
};
