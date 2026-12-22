import api, { assumeTrustedRoute, getAppContext } from '@forge/api';
import { kvs } from '@forge/kvs';
import { createRequire } from 'node:module';
import graphModule from '../core/graph.js';
import liveModule from './live.js';
import reviewStateModule from './review-state.js';

// Shared source builders for the UI resolver (src/resolvers/index.js)
// and the direct Rovo action handlers (src/resolvers/rovo.js). One
// place builds the data source, so the page and the agent read the
// same live data through the same code. The demo fixtures live on
// the backend, so the frontend bundle stays lean and the demo runs
// through the exact same pipeline as live data.
const require = createRequire(import.meta.url);
const sampleProject = require('../fixtures/sample-project.js');
const sampleCleanProject = require('../fixtures/sample-clean-project.js');

const { createGraphClient } = graphModule;
const { createLiveSource } = liveModule;
const { getReviewState } = reviewStateModule;

// Project keys look like WAY or KAN. Issue keys look like WAY-42.
// Anything else is rejected before it reaches an API call.
const PROJECT_KEY_RE = /^[A-Z0-9]+$/;
const ISSUE_KEY_RE = /^[A-Z0-9]+-\d+$/;

// Forge's route tag rejects a whole pre-built path passed as one
// interpolation, because it cannot tell trusted structure from user
// input. The live source builds paths as strings, so the resolver
// validates each one against a strict shape first, then marks it
// trusted. A path that fails validation throws before any request
// is made. Paths are built by our own code from validated keys and
// encodeURIComponent values, so a failure here is a bug, not input.
function trustedRoute(path) {
  if (typeof path !== 'string') throw new Error('Route must be a string.');
  if (!path.startsWith('/rest/api/3/') && !path.startsWith('/wiki/')) {
    throw new Error('Route must start with /rest/api/3/ or /wiki/.');
  }
  if (path.includes('..') || path.includes('\\') || path.includes(' ') || /[<>"`]/.test(path)) {
    throw new Error('Route contains an unsafe character.');
  }
  return assumeTrustedRoute(path);
}

// The site id the Teamwork Graph ARIs need. Rovo passes context
// alongside the payload; the frontend payload may carry it too; the
// install context is the last resort. Null means the graph cannot be
// read, which the live source reports as a data note, never as a guess.
function resolveCloudId(payload, context) {
  if (context && typeof context.cloudId === 'string' && context.cloudId.trim() !== '') return context.cloudId;
  if (payload && payload.context && typeof payload.context.cloudId === 'string' && payload.context.cloudId.trim() !== '') return payload.context.cloudId;
  if (payload && typeof payload.cloudId === 'string' && payload.cloudId.trim() !== '') return payload.cloudId;
  try {
    const ctx = getAppContext();
    const contexts = (ctx && ctx.installation && ctx.installation.contexts) || [];
    for (const entry of contexts) {
      if (entry && entry.cloudId) return entry.cloudId;
    }
  } catch (err) {
    // Outside the Forge runtime there is no app context.
  }
  return null;
}

// Build the source the handlers read from. With a project object in
// the payload the demo fixture path is used. Otherwise the live source
// reads real Jira issues, Confluence pages, and Teamwork Graph goals,
// pull requests, and deployments with the Forge APIs.
function buildSource(payload, context) {
  if (payload && payload.project) return localSource(payload.project);
  return createLiveSource({
    requestJira: (path, init) => api.asUser().requestJira(trustedRoute(path), init),
    requestConfluence: (path, init) => api.asUser().requestConfluence(trustedRoute(path), init),
    requestGraph: (query, variables, operationName) => api.asUser().requestTeamworkGraph(query, variables, operationName),
    cloudId: resolveCloudId(payload, context),
  });
}

// Local source for a demo project object. The actions run against it
// without an Atlassian account.
function localSource(project) {
  return {
    graph: createGraphClient(null),
    loadProject: async (key) => (project && project.key === key ? project : null),
    loadIssue: async (issueKey) => {
      if (!project) return null;
      const found = (project.issues || []).find((i) => i.key === issueKey);
      if (!found) return null;
      return { project, issue: found, links: (project.links || {})[issueKey] || [] };
    },
  };
}

function demoProjectForMode(mode) {
  if (mode === 'clean') return { project: sampleCleanProject, source: 'clean' };
  return { project: sampleProject, source: 'demo' };
}

function sourceForAction(payload, context) {
  const mode = payload && typeof payload.mode === 'string' ? payload.mode : null;
  if (mode === 'demo' || mode === 'clean') return localSource(demoProjectForMode(mode).project);
  if (payload && payload.project) return localSource(payload.project);
  return buildSource(payload, context);
}

// Stored reviewed and snoozed marks for one project, or null when
// the project key is missing or storage does not answer.
async function loadStoredState(payload) {
  const projectKey = payload && typeof payload.projectKey === 'string' ? payload.projectKey.trim().toUpperCase() : '';
  if (!projectKey || !PROJECT_KEY_RE.test(projectKey)) return null;
  try {
    return await getReviewState(kvs, projectKey);
  } catch (err) {
    return null;
  }
}

export {
  PROJECT_KEY_RE,
  ISSUE_KEY_RE,
  trustedRoute,
  resolveCloudId,
  buildSource,
  localSource,
  demoProjectForMode,
  sourceForAction,
  loadStoredState,
};
