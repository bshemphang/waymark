import Resolver from '@forge/resolver';
import api from '@forge/api';
import { kvs } from '@forge/kvs';
import { createRequire } from 'node:module';
import { checkProject, readiness } from '../core/drift.js';
import graphModule from '../core/graph.js';
import actionsModule from './actions.js';
import reviewStateModule from './review-state.js';
import lastProjectModule from './last-project.js';
import auditHistoryModule from './audit-history.js';
import themePreferenceModule from './theme-preference.js';
import { PROJECT_KEY_RE, trustedRoute, buildSource, demoProjectForMode, sourceForAction, loadStoredState } from './source.js';

// UI resolver, version 0.11. The frontend calls these through
// invoke() from @forge/bridge, which is what @forge/resolver is
// for. Rovo actions do NOT go through this resolver: each action
// has its own direct Forge function handler in src/resolvers/rovo.js,
// as the Atlassian Rovo Agent tutorial prescribes. The one action
// the UI also needs, review-issue for the issue panel, stays here
// because invoke() can only reach resolver functions.
const require = createRequire(import.meta.url);

const { resolveProjectGoals } = graphModule;
const { reviewIssue, enrichFindings } = actionsModule;
const { getReviewState, setReviewState } = reviewStateModule;
const { getLastProject, setLastProject } = lastProjectModule;
const { getAuditHistory, recordAuditRun, clearAuditHistory } = auditHistoryModule;
const { getThemePreference, setThemePreference } = themePreferenceModule;

const resolver = new Resolver();

// Drift review for one project. mode demo or clean serves a fixture
// from the backend. With a projectKey the live source reads real Jira
// data for that project. Anything the live read could not reach is
// named in dataNotes, never invented. Stored reviewed and snoozed
// marks are loaded on the backend, so the open list, the open health
// score, and the readiness verdict reflect them.
resolver.define('getDriftReview', async ({ payload, context }) => {
  const mode = payload && typeof payload.mode === 'string' ? payload.mode : null;
  if (mode === 'demo' || mode === 'clean' || (payload && payload.project)) {
    const demo = payload && payload.project ? { project: payload.project, source: 'demo' } : demoProjectForMode(mode);
    const project = demo.project;
    if (!project || !Array.isArray(project.issues)) {
      return { error: 'No project supplied. Pass a project with issues, links, and people.' };
    }
    const result = checkProject(project, new Date().toISOString(), {});
    result.readiness = readiness(result.openHealthScore, result.openFindings, result.coverage, {
      count: result.snoozedCount,
      high: result.snoozedHighCount,
    });
    // No demo note in dataNotes. The source switcher already labels the
    // sample projects, and the note rendered as a second summary line
    // repeating the first one. Data notes stay for live reviews only,
    // where they name what the live read could not reach.
    return { ...result, source: demo.source, dataNotes: [] };
  }
  const projectKey = payload && typeof payload.projectKey === 'string' ? payload.projectKey.trim().toUpperCase() : '';
  if (!projectKey || !PROJECT_KEY_RE.test(projectKey)) {
    return { error: 'No project supplied. Pass a projectKey for a live review, or run a sample review instead.' };
  }
  const source = buildSource(payload, context);
  const loaded = await source.loadProject(projectKey);
  if (!loaded || !Array.isArray(loaded.issues)) {
    return { error: 'Project ' + projectKey + ' could not be read. Check the key and that you can see the project.' };
  }
  const stored = await getReviewState(kvs, projectKey);
  const options = {};
  if (stored) {
    options.reviewState = {
      reviewed: (stored.reviewed || []).map((m) => (typeof m === 'string' ? m : m.id)),
      snoozed: (stored.snoozed || []).map((m) => (typeof m === 'string' ? m : m.id)),
    };
  }
  const project = await resolveProjectGoals(loaded, source.graph);
  const result = checkProject(project, new Date().toISOString(), options);
  result.findings = enrichFindings(result.findings, project.baseUrl || null);
  result.openFindings = enrichFindings(result.openFindings, project.baseUrl || null);
  result.readiness = readiness(result.openHealthScore, result.openFindings, result.coverage, {
    count: result.snoozedCount,
    high: result.snoozedHighCount,
  });
  return { ...result, source: 'live', dataNotes: project.dataNotes || [] };
});

// Review one issue, for the Jira issue panel. Same handler the Rovo
// action uses, reached here through invoke() instead.
resolver.define('review-issue', async ({ payload, context }) => {
  const stored = await loadStoredState(payload);
  return reviewIssue(sourceForAction(payload, context), payload || {}, stored);
});

// The project picker: the Jira projects the user can see, key and
// name, so the dashboard never asks anyone to type a key blind.
resolver.define('listProjects', async () => {
  try {
    const res = await api.asUser().requestJira(trustedRoute('/rest/api/3/project/search?maxResults=50'));
    if (!res || !res.ok) return { error: 'Projects could not be read.' };
    const body = await res.json();
    const values = (body && body.values) || [];
    return {
      projects: values
        .filter((p) => p && typeof p.key === 'string' && p.key.trim() !== '')
        .map((p) => ({ key: p.key, name: p.name || p.key, id: p.id || null })),
    };
  } catch (err) {
    return { error: 'Projects could not be read.' };
  }
});

// Review state in Forge storage. Marks survive a reload. When storage
// does not answer, the frontend keeps session only marks and the
// stored flag says so.
resolver.define('getReviewState', async ({ payload }) => {
  const projectKey = payload && typeof payload.projectKey === 'string' ? payload.projectKey.trim() : '';
  if (!projectKey) return { error: 'projectKey is required.' };
  return getReviewState(kvs, projectKey);
});

resolver.define('setReviewState', async ({ payload }) => {
  const projectKey = payload && typeof payload.projectKey === 'string' ? payload.projectKey.trim() : '';
  if (!projectKey) return { error: 'projectKey is required.' };
  return setReviewState(kvs, projectKey, payload || {});
});

// Last selected project, per user. The full page has no context
// project, so it restores this on load instead of opening on an
// empty picker. The accountId comes from the view context, never
// from a new scope.
resolver.define('getLastProject', async ({ payload }) => {
  const accountId = payload && typeof payload.accountId === 'string' ? payload.accountId.trim() : '';
  if (!accountId) return { error: 'accountId is required.' };
  return getLastProject(kvs, accountId);
});

resolver.define('setLastProject', async ({ payload }) => {
  const accountId = payload && typeof payload.accountId === 'string' ? payload.accountId.trim() : '';
  if (!accountId) return { error: 'accountId is required.' };
  const projectKey = payload && typeof payload.projectKey === 'string' ? payload.projectKey.trim().toUpperCase() : '';
  if (!projectKey || !PROJECT_KEY_RE.test(projectKey)) return { error: 'projectKey is required.' };
  return setLastProject(kvs, accountId, projectKey);
});

resolver.define('getHealth', async () => {
  return { ok: true, app: 'waymark', version: '0.11.0' };
});

// Audit history in Forge storage. One small entry per run: date,
// project, health, open finding count. Capped at 20 runs per
// project, so storage stays small. The frontend records a run after
// each live or sample review and shows the recent list with a trend.
resolver.define('getAuditHistory', async ({ payload }) => {
  const projectKey = payload && typeof payload.projectKey === 'string' ? payload.projectKey.trim() : '';
  if (!projectKey) return { error: 'projectKey is required.' };
  return getAuditHistory(kvs, projectKey);
});

resolver.define('recordAuditRun', async ({ payload }) => {
  const projectKey = payload && typeof payload.projectKey === 'string' ? payload.projectKey.trim() : '';
  if (!projectKey) return { error: 'projectKey is required.' };
  return recordAuditRun(kvs, projectKey, payload || {});
});

resolver.define('clearAuditHistory', async ({ payload }) => {
  const projectKey = payload && typeof payload.projectKey === 'string' ? payload.projectKey.trim() : '';
  if (!projectKey) return { error: 'projectKey is required.' };
  return clearAuditHistory(kvs, projectKey);
});

// Theme preference, per user. "light", "dark", or "auto" for follow
// Jira. A manual choice wins over the automatic theme until the user
// picks "auto" again. No new scope: the accountId comes from the
// view context.
resolver.define('getThemePreference', async ({ payload }) => {
  const accountId = payload && typeof payload.accountId === 'string' ? payload.accountId.trim() : '';
  if (!accountId) return { error: 'accountId is required.' };
  return getThemePreference(kvs, accountId);
});

resolver.define('setThemePreference', async ({ payload }) => {
  const accountId = payload && typeof payload.accountId === 'string' ? payload.accountId.trim() : '';
  if (!accountId) return { error: 'accountId is required.' };
  return setThemePreference(kvs, accountId, payload && payload.theme);
});

export const handler = resolver.getDefinitions();
