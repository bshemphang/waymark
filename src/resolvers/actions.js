// Waymark Rovo actions, version 0.11.
// Six read only handlers against the same core the project page
// uses, so the answer in chat and the list on the page always agree.
// No action writes to Jira, Confluence, or the graph. No action calls
// an LLM. Unavailable is never invented: a linked object that cannot
// be read comes back as an unavailable finding, and a project or issue
// that cannot be read comes back as an error that says so.
//
// These handlers are the shared logic, not the Forge entry points.
// The manifest wires each action to its own direct Forge function
// handler in src/resolvers/rovo.js, one named export per action, as
// the Atlassian Rovo Agent tutorial prescribes. The @forge/resolver
// pattern stays only for UI Kit invoke calls from the frontend, which
// is what it is for: the resolver dispatches on call.functionKey,
// which a Rovo action invocation does not carry, so routing a Rovo
// action through the resolver would fail on every call.
//
// The source is the seam between these handlers and real data. It has:
//   loadProject(projectKey) -> project object shaped like the fixture,
//     or null when the project cannot be read.
//   loadIssue(issueKey) -> { project, issue, links } or null.
//   graph -> a Teamwork Graph client from src/core/graph.js.
// In the local build the source serves the fixture and a graph client
// with no fetcher. In the live Forge app the source reads real Jira
// issues, Confluence pages, and graph goals, pull requests, and
// deployments, and passes the same plain objects into the same core.
//
// Review state is passed in as a third argument by the caller, so
// reviewed and snoozed marks are reflected in openFindings, the open
// health score, and the release readiness verdict. UI and Rovo never
// disagree on project health.

const { checkIssue, checkProject, coverageFor, readiness, findingId } = require('../core/drift.js');
const { resolveGoalLinks, resolveProjectGoals } = require('../core/graph.js');

const GOAL_KINDS = ['goal-drift', 'goal-changed', 'goal-unavailable'];
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 10;

// now is an optional ISO timestamp, used only by tests so the
// checkedAt stamp stays deterministic. When it is absent the real
// clock is used, which is what the live app and Rovo always do. No
// check reads the current date, so now never changes the findings.
function resolveNow(params) {
  const now = params && params.now;
  return typeof now === 'string' && now.trim() !== '' ? now : new Date().toISOString();
}

function resolveLimit(params) {
  const raw = params && params.limit;
  const n = typeof raw === 'number' ? Math.floor(raw) : parseInt(raw, 10);
  if (!n || n < 1) return DEFAULT_LIMIT;
  if (n > MAX_LIMIT) return MAX_LIMIT;
  return n;
}

function needString(params, name) {
  const value = params && params[name];
  if (typeof value === 'string' && value.trim() !== '') return null;
  return { error: 'Missing required input: ' + name + ' is required.' };
}

// Attach the Jira issue URL to every finding, so Rovo chat and the
// dashboard render clickable links. The base URL comes from the
// loaded project; the demo fixture has none, so its findings carry
// no issueUrl. Evidence already carries pageUrl and goalUrl.
function enrichFindings(findings, baseUrl) {
  if (!baseUrl) return findings;
  return findings.map((f) => ({ ...f, issueUrl: baseUrl + '/browse/' + f.issueKey }));
}

function runCheck(project, params, reviewState) {
  const options = {};
  if (reviewState) {
    options.reviewState = {
      reviewed: (reviewState.reviewed || []).map((m) => (typeof m === 'string' ? m : m.id)),
      snoozed: (reviewState.snoozed || []).map((m) => (typeof m === 'string' ? m : m.id)),
    };
  }
  const result = checkProject(project, resolveNow(params), options);
  result.findings = enrichFindings(result.findings, project.baseUrl || null);
  result.openFindings = enrichFindings(result.openFindings, project.baseUrl || null);
  result.readiness = readiness(result.openHealthScore, result.openFindings, result.coverage, {
    count: result.snoozedCount,
    high: result.snoozedHighCount,
  });
  return result;
}

async function loadProjectOrError(source, projectKey) {
  if (!source || typeof source.loadProject !== 'function') {
    return { error: 'Project ' + projectKey + ' could not be read: no project source is wired.' };
  }
  const project = await source.loadProject(projectKey);
  if (!project || !Array.isArray(project.issues)) {
    return { error: 'Project ' + projectKey + ' could not be read.' };
  }
  return { project };
}

// Action 1: reviewProject. Full drift review for one project, worst
// first, with the release readiness verdict.
async function reviewProject(source, params, reviewState) {
  const missing = needString(params, 'projectKey');
  if (missing) return missing;
  const loaded = await loadProjectOrError(source, params.projectKey);
  if (loaded.error) return loaded;
  const project = await resolveProjectGoals(loaded.project, source && source.graph);
  return runCheck(project, params, reviewState);
}

// Action 2: reviewIssue. Findings for one issue only, plus a clean flag
// when the array is empty. An unreadable issue is an error, not a guess.
async function reviewIssue(source, params, reviewState) {
  const missing = needString(params, 'issueKey');
  if (missing) return missing;
  if (!source || typeof source.loadIssue !== 'function') {
    return { error: 'Issue ' + params.issueKey + ' could not be read: no issue source is wired.' };
  }
  const found = await source.loadIssue(params.issueKey);
  if (!found || !found.issue) {
    return { error: 'Issue ' + params.issueKey + ' could not be read.' };
  }
  const links = await resolveGoalLinks(found.links || [], source.graph);
  const findings = checkIssue(found.issue, links, (found.project && found.project.people) || {});
  const state = reviewState || null;
  const reviewedSet = new Set(state ? (state.reviewed || []).map((m) => (typeof m === 'string' ? m : m.id)) : []);
  const snoozedSet = new Set(state ? (state.snoozed || []).map((m) => (typeof m === 'string' ? m : m.id)) : []);
  const openFindings = findings.filter((f) => !reviewedSet.has(findingId(f)) && !snoozedSet.has(findingId(f)));
  const baseUrl = (found.project && found.project.baseUrl) || null;
  // Coverage for this one issue, from the resolved links: what was
  // actually read decides whether the panel may claim the issue
  // matches its linked decisions and goals.
  const coverage = coverageFor({
    issues: [found.issue],
    links: { [found.issue.key]: links },
    graphAttempted: found.project ? found.project.graphAttempted : undefined,
  });
  return {
    issueKey: found.issue.key || params.issueKey,
    checkedAt: resolveNow(params),
    status: found.issue.status || 'unknown',
    issueUrl: baseUrl ? baseUrl + '/browse/' + (found.issue.key || params.issueKey) : null,
    findings: enrichFindings(findings, baseUrl),
    openFindings: enrichFindings(openFindings, baseUrl),
    coverage,
    clean: openFindings.length === 0,
  };
}

// Action 3: listHighFindings. The full rollup, so the short list is
// honest about what was left out, plus high findings only, cut at the
// limit, with the total high count beside the slice.
async function listHighFindings(source, params, reviewState) {
  const missing = needString(params, 'projectKey');
  if (missing) return missing;
  const loaded = await loadProjectOrError(source, params.projectKey);
  if (loaded.error) return loaded;
  const limit = resolveLimit(params);
  const project = await resolveProjectGoals(loaded.project, source && source.graph);
  const result = runCheck(project, params, reviewState);
  const high = result.openFindings.filter((f) => f.severity === 'high');
  return {
    projectKey: result.projectKey,
    checkedAt: result.checkedAt,
    issueCount: result.issueCount,
    openIssueCount: result.openIssueCount,
    findingCount: result.findingCount,
    openCount: result.openCount,
    cleanIssueCount: result.cleanIssueCount,
    coverage: result.coverage,
    healthScore: result.healthScore,
    openHealthScore: result.openHealthScore,
    readiness: result.readiness,
    bySeverity: result.bySeverity,
    byKind: result.byKind,
    totalHigh: high.length,
    limit,
    findings: high.slice(0, limit),
  };
}

// Action 4: checkGoalDrift. Goal findings only. A graph failure turns
// linked goals into goal-unavailable findings and is named in graphNote,
// instead of failing the whole answer or guessing goal status.
async function checkGoalDrift(source, params, reviewState) {
  const missing = needString(params, 'projectKey');
  if (missing) return missing;
  const loaded = await loadProjectOrError(source, params.projectKey);
  if (loaded.error) return loaded;
  const project = await resolveProjectGoals(loaded.project, source && source.graph);
  const result = runCheck(project, params, reviewState);
  const goalId = params.goalId || null;
  let findings = result.openFindings.filter((f) => GOAL_KINDS.includes(f.kind));
  if (goalId) {
    const issueKeys = new Set();
    for (const issue of project.issues || []) {
      const links = (project.links || {})[issue.key] || [];
      if (links.some((l) => l.type === 'goal' && (l.goalId === goalId || l.id === goalId))) {
        issueKeys.add(issue.key);
      }
    }
    findings = findings.filter((f) => issueKeys.has(f.issueKey));
  }
  let linkedGoalsRead = 0;
  let linkedGoalsUnavailable = 0;
  for (const issue of project.issues || []) {
    const links = (project.links || {})[issue.key] || [];
    for (const link of links) {
      if (link.type !== 'goal') continue;
      if (link.goal === 'unavailable') linkedGoalsUnavailable += 1;
      else if (link.goal) linkedGoalsRead += 1;
    }
  }
  const out = {
    projectKey: result.projectKey,
    checkedAt: result.checkedAt,
    goalId,
    findings,
    coverage: result.coverage,
    linkedGoalsRead,
    linkedGoalsUnavailable,
  };
  if (linkedGoalsUnavailable > 0) {
    out.graphNote = 'Teamwork Graph could not be read for ' + linkedGoalsUnavailable
      + ' linked goal(s); those goals are shown as unavailable, not guessed.';
  }
  return out;
}

// Action 5: explainFinding. One finding, unchanged, pinned by project,
// issue, and kind. No words are added. No match is reported plainly.
async function explainFinding(source, params, reviewState) {
  const missing = needString(params, 'projectKey') || needString(params, 'issueKey') || needString(params, 'kind');
  if (missing) return missing;
  const loaded = await loadProjectOrError(source, params.projectKey);
  if (loaded.error) return loaded;
  const project = await resolveProjectGoals(loaded.project, source && source.graph);
  const result = runCheck(project, params, reviewState);
  const finding = result.findings.find((f) => f.issueKey === params.issueKey && f.kind === params.kind);
  if (!finding) {
    return { error: 'No finding of kind ' + params.kind + ' for issue ' + params.issueKey + ' in project ' + params.projectKey + '.' };
  }
  return { finding };
}

// Action 6: projectHealth. One number with the reason behind it: the
// fixed formula, the severity counts, and the top three open findings,
// plus the release readiness verdict.
async function projectHealth(source, params, reviewState) {
  const missing = needString(params, 'projectKey');
  if (missing) return missing;
  const loaded = await loadProjectOrError(source, params.projectKey);
  if (loaded.error) return loaded;
  const project = await resolveProjectGoals(loaded.project, source && source.graph);
  const result = runCheck(project, params, reviewState);
  return {
    projectKey: result.projectKey,
    checkedAt: result.checkedAt,
    healthScore: result.healthScore,
    openHealthScore: result.openHealthScore,
    readiness: result.readiness,
    coverage: result.coverage,
    bySeverity: result.bySeverity,
    findingCount: result.findingCount,
    openCount: result.openCount,
    issueCount: result.issueCount,
    openIssueCount: result.openIssueCount,
    cleanIssueCount: result.cleanIssueCount,
    topFindings: result.openFindings.slice(0, 3),
  };
}

module.exports = {
  reviewProject,
  reviewIssue,
  listHighFindings,
  checkGoalDrift,
  explainFinding,
  projectHealth,
  resolveLimit,
  enrichFindings,
  GOAL_KINDS,
};
