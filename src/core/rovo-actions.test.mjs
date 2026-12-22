// Tests for the Waymark Rovo actions and the Teamwork Graph client.
// Run with: node --test src/core/rovo-actions.test.mjs
// No network, no Atlassian account, no Forge runtime needed. The source
// serves the local fixture, and the graph client is fed stub fetchers,
// including one that throws, to prove a graph failure degrades cleanly.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const fixture = require('./../fixtures/sample-project.js');
const { createGraphClient, resolveGoalLinks, resolveProjectGoals } = require('./graph.js');
const actions = require('./../resolvers/actions.js');

const NOW = '2026-11-30T09:00:00.000Z';

// Local source: serves the fixture. The graph client has no fetcher,
// so embedded goal data passes through and id-only links go unavailable.
function localSource(projectOverride) {
  const project = projectOverride || fixture;
  return {
    graph: createGraphClient(null),
    loadProject: async (key) => (key === project.key ? project : null),
    loadIssue: async (issueKey) => {
      const issue = (project.issues || []).find((i) => i.key === issueKey);
      if (!issue) return null;
      return { project, issue, links: (project.links || {})[issueKey] || [] };
    },
  };
}

// Source with a failing graph fetcher, and goal links that carry only an
// id, so the graph has to be consulted and fails. Jira and Confluence
// data is the same fixture.
function failingGraphSource() {
  const project = JSON.parse(JSON.stringify(fixture));
  project.links['WAY-1'] = [
    { type: 'goal', id: 'goal-1', goalId: 'goal-1' },
    { type: 'blocked-by', id: 'WAY-9' },
  ];
  project.links['WAY-8'] = [{ type: 'goal', id: 'goal-2', goalId: 'goal-2' }];
  project.links['WAY-13'] = [{ type: 'goal', id: 'goal-3', goalId: 'goal-3' }];
  return {
    graph: createGraphClient(async () => { throw new Error('graph gateway timeout'); }),
    loadProject: async (key) => (key === project.key ? project : null),
    loadIssue: async (issueKey) => {
      const issue = (project.issues || []).find((i) => i.key === issueKey);
      if (!issue) return null;
      return { project, issue, links: (project.links || {})[issueKey] || [] };
    },
  };
}

test('graph client without a fetcher returns unavailable and never throws', async () => {
  const client = createGraphClient(null);
  const result = await client.getGoal('goal-1');
  assert.equal(result.ok, false);
  assert.match(result.reason, /Teamwork Graph could not be read/);
});

test('graph client turns a throwing fetcher into unavailable', async () => {
  const client = createGraphClient(async () => { throw new Error('boom'); });
  const result = await client.getGoal('goal-1');
  assert.equal(result.ok, false);
  assert.match(result.reason, /boom/);
  const good = createGraphClient(async (id) => ({ title: 'Ship checkout', status: 'at-risk' }));
  const found = await good.getGoal('goal-1');
  assert.equal(found.ok, true);
  assert.equal(found.goal.title, 'Ship checkout');
});

test('resolveGoalLinks passes embedded goals through and marks id-only links unavailable', async () => {
  const links = [
    { type: 'goal', id: 'goal-1', goal: { title: 'Ship checkout', status: 'at-risk' } },
    { type: 'goal', id: 'goal-2', goalId: 'goal-2' },
    { type: 'decision-page', id: 'page-1', page: { title: 'Decision', updatedAt: NOW } },
  ];
  const out = await resolveGoalLinks(links, createGraphClient(null));
  assert.equal(out[0].goal.title, 'Ship checkout');
  assert.equal(out[1].goal, 'unavailable');
  assert.equal(out[2].type, 'decision-page');
});

test('reviewProject returns the full rollup with the readiness verdict', async () => {
  const result = await actions.reviewProject(localSource(), { projectKey: 'WAY', now: NOW });
  assert.equal(result.error, undefined);
  assert.equal(result.issueCount, 14);
  assert.equal(result.findingCount, 9);
  assert.equal(result.healthScore, 56);
  assert.equal(result.openHealthScore, 56);
  assert.equal(result.readiness, 'Needs review');
  assert.equal(result.bySeverity.high, 3);
  assert.equal(result.bySeverity.medium, 4);
  assert.equal(result.bySeverity.low, 2);
  assert.equal(result.thresholds, undefined);
  assert.equal(result.findings[0].severity, 'high');
});

test('reviewProject reflects stored review state in the open list', async () => {
  const reviewState = {
    reviewed: [{ id: 'WAY-4:decision-drift', reviewedAt: NOW }],
    snoozed: [],
  };
  const result = await actions.reviewProject(localSource(), { projectKey: 'WAY', now: NOW }, reviewState);
  assert.equal(result.findingCount, 9);
  assert.equal(result.healthScore, 56);
  assert.equal(result.openCount, 8);
  // One high finding verified, 8 points back: 56 plus 8.
  assert.equal(result.openHealthScore, 64);
  assert.equal(result.reviewedCount, 1);
});

test('reviewProject reports an unknown project as an error, not a guess', async () => {
  const result = await actions.reviewProject(localSource(), { projectKey: 'NOPE', now: NOW });
  assert.match(result.error, /could not be read/);
  const missing = await actions.reviewProject(localSource(), { now: NOW });
  assert.match(missing.error, /projectKey is required/);
});

test('reviewIssue returns findings for one issue and a clean flag for a clean issue', async () => {
  const drifted = await actions.reviewIssue(localSource(), { issueKey: 'WAY-1', now: NOW });
  assert.equal(drifted.error, undefined);
  assert.equal(drifted.issueKey, 'WAY-1');
  assert.equal(drifted.status, 'Blocked');
  assert.equal(drifted.findings.length, 2);
  assert.equal(drifted.clean, false);
  assert.deepEqual(drifted.findings.map((f) => f.kind).sort(), ['blocker-done', 'goal-drift']);
  const clean = await actions.reviewIssue(localSource(), { issueKey: 'WAY-10', now: NOW });
  assert.equal(clean.findings.length, 0);
  assert.equal(clean.clean, true);
  const unknown = await actions.reviewIssue(localSource(), { issueKey: 'WAY-99', now: NOW });
  assert.match(unknown.error, /could not be read/);
});

test('listHighFindings returns the rollup, the total high count, and a cut slice', async () => {
  const result = await actions.listHighFindings(localSource(), { projectKey: 'WAY', limit: 2, now: NOW });
  assert.equal(result.totalHigh, 3);
  assert.equal(result.findings.length, 2);
  assert.ok(result.findings.every((f) => f.severity === 'high'));
  assert.equal(result.healthScore, 56);
  assert.equal(result.findingCount, 9);
  const capped = await actions.listHighFindings(localSource(), { projectKey: 'WAY', limit: 500, now: NOW });
  assert.equal(capped.limit, 50);
  assert.equal(capped.findings.length, 3);
  const fallback = await actions.listHighFindings(localSource(), { projectKey: 'WAY', limit: 0, now: NOW });
  assert.equal(fallback.limit, 10);
});

test('checkGoalDrift returns goal findings only, with read and unavailable counts', async () => {
  const result = await actions.checkGoalDrift(localSource(), { projectKey: 'WAY', now: NOW });
  assert.equal(result.error, undefined);
  assert.deepEqual(result.findings.map((f) => f.kind).sort(), ['goal-changed', 'goal-drift', 'goal-drift', 'goal-unavailable']);
  assert.equal(result.linkedGoalsRead, 3);
  assert.equal(result.linkedGoalsUnavailable, 1);
  assert.match(result.graphNote, /could not be read/);
  const one = await actions.checkGoalDrift(localSource(), { projectKey: 'WAY', goalId: 'goal-3', now: NOW });
  assert.deepEqual(one.findings.map((f) => f.kind), ['goal-drift']);
  assert.deepEqual(one.findings.map((f) => f.issueKey), ['WAY-13']);
});

test('checkGoalDrift with a failing graph reports goal-unavailable and names it', async () => {
  const result = await actions.checkGoalDrift(failingGraphSource(), { projectKey: 'WAY', now: NOW });
  assert.equal(result.linkedGoalsRead, 0);
  assert.equal(result.linkedGoalsUnavailable, 4);
  assert.ok(result.findings.every((f) => f.kind === 'goal-unavailable'));
  assert.equal(result.findings.length, 4);
  assert.match(result.graphNote, /could not be read/);
});

test('reviewProject still returns Jira and Confluence findings when the graph fails', async () => {
  const result = await actions.reviewProject(failingGraphSource(), { projectKey: 'WAY', now: NOW });
  assert.equal(result.error, undefined);
  assert.equal(result.byKind['decision-drift'], 1);
  assert.equal(result.byKind['goal-unavailable'], 4);
  assert.equal(result.byKind['missing-evidence'], 1);
  assert.equal(result.byKind['blocked-no-link'], 1);
  assert.equal(result.byKind['goal-drift'], undefined);
  assert.equal(result.byKind['goal-off-track'], undefined);
  assert.equal(result.byKind.orphaned, undefined);
  assert.equal(result.byKind.overdue, undefined);
});

test('explainFinding returns one finding unchanged, and says so when there is none', async () => {
  const result = await actions.explainFinding(localSource(), { projectKey: 'WAY', issueKey: 'WAY-4', kind: 'decision-drift', now: NOW });
  assert.equal(result.error, undefined);
  assert.equal(result.finding.kind, 'decision-drift');
  assert.equal(result.finding.severity, 'high');
  assert.equal(result.finding.issueKey, 'WAY-4');
  assert.equal(result.finding.evidence.pageTitle, 'Checkout decision');
  assert.ok(result.finding.nextStep.length > 0);
  const none = await actions.explainFinding(localSource(), { projectKey: 'WAY', issueKey: 'WAY-4', kind: 'goal-drift', now: NOW });
  assert.match(none.error, /No finding of kind goal-drift for issue WAY-4/);
});

test('projectHealth returns the fixed score, the counts, and the top three findings', async () => {
  const result = await actions.projectHealth(localSource(), { projectKey: 'WAY', now: NOW });
  assert.equal(result.healthScore, 56);
  assert.equal(result.openHealthScore, 56);
  assert.equal(result.readiness, 'Needs review');
  assert.equal(result.findingCount, 9);
  assert.equal(result.openCount, 9);
  assert.equal(result.issueCount, 14);
  assert.equal(result.openIssueCount, 13);
  assert.equal(result.cleanIssueCount, 6);
  assert.deepEqual(result.bySeverity, { high: 3, medium: 4, low: 2 });
  assert.equal(result.topFindings.length, 3);
  assert.ok(result.topFindings.every((f) => f.severity === 'high'));
});

test('reviewProject returns coverage with the verdict, and reviewIssue returns per-issue coverage', async () => {
  const project = await actions.reviewProject(localSource(), { projectKey: 'WAY', now: NOW });
  assert.deepEqual(project.coverage, {
    issuesChecked: 14,
    decisionsRead: 1,
    decisionsUnavailable: 1,
    goalsRead: 3,
    goalsUnavailable: 1,
    evidenceRead: 1,
    goalsAttempted: true,
  });
  assert.equal(project.readiness, 'Needs review');
  const drifted = await actions.reviewIssue(localSource(), { issueKey: 'WAY-1', now: NOW });
  assert.equal(drifted.checkedAt, NOW);
  assert.deepEqual(drifted.coverage, {
    issuesChecked: 1,
    decisionsRead: 0,
    decisionsUnavailable: 0,
    goalsRead: 1,
    goalsUnavailable: 0,
    evidenceRead: 0,
    goalsAttempted: true,
  });
  // A clean issue with nothing linked still reports its coverage,
  // so the panel can say Unlinked instead of a false green match.
  const clean = await actions.reviewIssue(localSource(), { issueKey: 'WAY-10', now: NOW });
  assert.equal(clean.clean, true);
  assert.deepEqual(clean.coverage, {
    issuesChecked: 1,
    decisionsRead: 0,
    decisionsUnavailable: 0,
    goalsRead: 0,
    goalsUnavailable: 0,
    evidenceRead: 0,
    goalsAttempted: true,
  });
  const health = await actions.projectHealth(localSource(), { projectKey: 'WAY', now: NOW });
  assert.deepEqual(health.coverage, project.coverage);
  const high = await actions.listHighFindings(localSource(), { projectKey: 'WAY', now: NOW });
  assert.deepEqual(high.coverage, project.coverage);
  const goals = await actions.checkGoalDrift(localSource(), { projectKey: 'WAY', now: NOW });
  assert.deepEqual(goals.coverage, project.coverage);
});
