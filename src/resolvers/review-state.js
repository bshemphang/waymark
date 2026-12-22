// Waymark review state in Forge storage.
// Reviewed and snoozed marks are keyed by a stable finding identity,
// issue key plus kind, so they survive a reload and a new review run.
// Marks are structured with timestamps: reviewed marks carry
// reviewedAt, snoozed marks carry snoozedUntil, so a snooze expires
// after 7 days instead of hiding a finding forever, and a reviewed
// mark can be compared against newer decision edits. The storage
// client is injected, so this module runs in plain Node with a fake
// store for tests and in the Forge runtime with the real storage API.
// Every function is safe when storage throws: reads fall back to
// empty state and writes report stored false, never throw.

const MAX_MARKS = 500;
const SNOOZE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

function stateKey(projectKey) {
  return 'waymark:review-state:' + projectKey;
}

function nowIso() {
  return new Date().toISOString();
}

// Clean one list of marks into structured objects, deduplicated by id.
// Old string marks are accepted and upgraded with a fresh timestamp,
// so stored state from earlier versions keeps working.
function cleanMarks(value, kind, now) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    let mark = null;
    if (typeof item === 'string' && item.trim() !== '') {
      mark = kind === 'snoozed'
        ? { id: item, snoozedUntil: new Date(new Date(now).getTime() + SNOOZE_DAYS * DAY_MS).toISOString() }
        : { id: item, reviewedAt: now };
    } else if (item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim() !== '') {
      mark = kind === 'snoozed'
        ? { id: item.id, snoozedUntil: typeof item.snoozedUntil === 'string' ? item.snoozedUntil : null }
        : { id: item.id, reviewedAt: typeof item.reviewedAt === 'string' ? item.reviewedAt : now };
    }
    if (!mark) continue;
    if (seen.has(mark.id)) continue;
    seen.add(mark.id);
    out.push(mark);
    if (out.length >= MAX_MARKS) break;
  }
  return out;
}

// Drop snoozes whose time has run out. A finding snoozed 7 days ago
// comes back into the open list on its own.
function dropExpiredSnoozes(snoozed, now) {
  const nowMs = new Date(now).getTime();
  return snoozed.filter((mark) => {
    if (!mark.snoozedUntil) return true;
    return new Date(mark.snoozedUntil).getTime() > nowMs;
  });
}

function markIds(marks) {
  return marks.map((m) => m.id);
}

// Read the stored state for one project. Missing or unreadable
// storage returns empty marks with stored false.
async function getReviewState(store, projectKey, now) {
  const at = now || nowIso();
  const empty = { projectKey, reviewed: [], snoozed: [], stored: false };
  if (!store || typeof store.get !== 'function') return empty;
  try {
    const saved = await store.get(stateKey(projectKey));
    if (!saved || typeof saved !== 'object') return empty;
    const reviewed = cleanMarks(saved.reviewed, 'reviewed', at);
    const snoozed = dropExpiredSnoozes(cleanMarks(saved.snoozed, 'snoozed', at), at);
    return { projectKey, reviewed, snoozed, stored: true };
  } catch (err) {
    return empty;
  }
}

// Write the stored state for one project. The caller passes mark ids
// or mark objects; timestamps are set here, so a fresh snooze always
// starts now. A snooze id that is already stored keeps its original
// expiry: re-saving the current state never extends a snooze, only a
// new snooze stamps a new 7 days. Dropping an id unsnoozes it.
// Returns the saved state with stored true, or the cleaned input
// with stored false when the write failed. Never throws.
async function setReviewState(store, projectKey, state, now) {
  const at = now || nowIso();
  const reviewed = cleanMarks(state && state.reviewed, 'reviewed', at);
  let snoozed = cleanMarks(state && state.snoozed, 'snoozed', at);
  // Preserve the expiry of snoozes that are already stored. The
  // frontend re-sends the whole id list on every change, so without
  // this merge every save would silently extend every open snooze.
  const incomingStringIds = new Set(
    (Array.isArray(state && state.snoozed) ? state.snoozed : [])
      .filter((item) => typeof item === 'string')
      .map((item) => item.trim()),
  );
  if (store && typeof store.get === 'function' && incomingStringIds.size > 0) {
    try {
      const saved = await store.get(stateKey(projectKey));
      const stored = saved && typeof saved === 'object'
        ? cleanMarks(saved.snoozed, 'snoozed', at) : [];
      const byId = new Map(stored.map((m) => [m.id, m]));
      snoozed = snoozed.map((m) => {
        const old = byId.get(m.id);
        if (incomingStringIds.has(m.id) && old && old.snoozedUntil) {
          return { id: m.id, snoozedUntil: old.snoozedUntil };
        }
        return m;
      });
    } catch (err) {
      // Fall through with the freshly stamped snoozes.
    }
  }
  const cleaned = { projectKey, reviewed, snoozed, stored: false };
  if (!store || typeof store.set !== 'function') return cleaned;
  try {
    await store.set(stateKey(projectKey), { reviewed, snoozed });
    return { ...cleaned, stored: true };
  } catch (err) {
    return cleaned;
  }
}

// Add one mark to a list, or remove it when it is already there.
// Used by the frontend toggle, so one tap marks and the next unmarks.
function toggleMark(marks, id, kind, now) {
  const at = now || nowIso();
  const existing = marks.find((m) => m.id === id);
  if (existing) return marks.filter((m) => m.id !== id);
  const mark = kind === 'snoozed'
    ? { id, snoozedUntil: new Date(new Date(at).getTime() + SNOOZE_DAYS * DAY_MS).toISOString() }
    : { id, reviewedAt: at };
  return [...marks, mark];
}

// Stable identity for one finding, used as the stored mark.
function findingId(finding) {
  return finding.issueKey + ':' + finding.kind;
}

module.exports = {
  getReviewState,
  setReviewState,
  toggleMark,
  findingId,
  stateKey,
  markIds,
  dropExpiredSnoozes,
  MAX_MARKS,
  SNOOZE_DAYS,
};
