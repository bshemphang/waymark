// Tests for Waymark drift logic. Run with: node --test src/core/drift.test.mjs
// Synthetic cases plus a clean pass, a permission case, and a fixture
// integration test that pins the exact counts. The cut checks get
// their own test: orphaned, stale, blocked-quiet, overdue, and
// due-soon must not fire at all, because they are Jira filters, not
// cross-product drift. No network, no Atlassian account, no Forge
// runtime needed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { checkIssue, checkProject, readiness } = require('./drift.js');

const NOW = '2026-11-30T09:00:00.000Z';
const people = {
  'user-active': { displayName: 'Asha', active: true },
  'user-left': { displayName: 'Ravi', active: false },
};

function baseIssue(overrides) {
  return {
    key: 'WAY-1',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    updatedAt: '2026-11-28T09:00:00.000Z',
    createdAt: '2026-11-28T09:00:00.000Z',
    lastCommentAt: '2026-11-28T09:00:00.000Z',
    dueDate: '2026-12-15T09:00:00.000Z',
    assigneeAccountId: 'user-active',
    hasEvidence: true,
    onTrack: true,
    ...overrides,
  };
}

test('decision drift fires when a decision page changed after the issue', () => {
  const links = [{ type: 'decision-page', id: 'page-1', page: { title: 'Checkout decision', updatedAt: '2026-11-29T09:00:00.000Z', url: 'https://example.test/page-1' } }];
  const found = checkIssue(baseIssue({}), links, people);
  assert.equal(found.filter((f) => f.kind === 'decision-drift').length, 1);
  assert.equal(found[0].severity, 'high');
});

test('decision drift does not fire when the issue was reviewed after the change', () => {
  const links = [{ type: 'decision-page', id: 'page-1', page: { title: 'Checkout decision', updatedAt: '2026-11-29T09:00:00.000Z' } }];
  const found = checkIssue(baseIssue({ reviewedAfterDecisionAt: '2026-11-29T10:00:00.000Z' }), links, people);
  assert.equal(found.filter((f) => f.kind === 'decision-drift').length, 0);
});

test('decision drift does not fire for a done issue', () => {
  const links = [{ type: 'decision-page', id: 'page-1', page: { title: 'Checkout decision', updatedAt: '2026-11-29T09:00:00.000Z' } }];
  const found = checkIssue(baseIssue({ status: 'Done', statusCategory: 'done' }), links, people);
  assert.equal(found.filter((f) => f.kind === 'decision-drift').length, 0);
});

test('decision drift evidence carries the page owners when the graph names them', () => {
  const links = [{ type: 'decision-page', id: 'page-1', page: { title: 'Checkout decision', updatedAt: '2026-11-29T09:00:00.000Z', author: 'Maya', owners: ['Maya', 'Asha'] } }];
  const found = checkIssue(baseIssue({}), links, people);
  assert.deepEqual(found.find((f) => f.kind === 'decision-drift').evidence.pageOwners, ['Maya', 'Asha']);
  const noOwners = checkIssue(baseIssue({}), [{ type: 'decision-page', id: 'page-1', page: { title: 'Checkout decision', updatedAt: '2026-11-29T09:00:00.000Z', author: 'Maya' } }], people);
  assert.equal(noOwners.find((f) => f.kind === 'decision-drift').evidence.pageOwners, null);
});

test('missing evidence fires for in review with no linked page or pull request', () => {
  const found = checkIssue(baseIssue({ status: 'In Review', hasEvidence: false }), [], people);
  assert.equal(found.filter((f) => f.kind === 'missing-evidence').length, 1);
});

test('missing evidence clears with a real pull request, not a generic relates link', () => {
  const withPr = checkIssue(baseIssue({ status: 'In Review' }), [{ type: 'pull-request', id: 'pr-1', pr: { title: 'Fix', url: 'https://example.test/pr-1' } }], people);
  assert.equal(withPr.filter((f) => f.kind === 'missing-evidence').length, 0);
  const withRelates = checkIssue(baseIssue({ status: 'In Review' }), [{ type: 'relates-to', id: 'WAY-9' }], people);
  assert.equal(withRelates.filter((f) => f.kind === 'missing-evidence').length, 1);
  const withDeployment = checkIssue(baseIssue({ status: 'Done', statusCategory: 'done' }), [{ type: 'deployment', id: 'dep-1', deployment: { title: 'Prod', url: 'https://example.test/dep-1' } }], people);
  assert.equal(withDeployment.filter((f) => f.kind === 'missing-evidence').length, 0);
});

test('goal drift fires when the linked goal is at risk, and when it is off track', () => {
  const atRisk = checkIssue(baseIssue({}), [{ type: 'goal', id: 'goal-1', goal: { title: 'Ship checkout', status: 'at-risk' } }], people);
  assert.equal(atRisk.filter((f) => f.kind === 'goal-drift').length, 1);
  assert.match(atRisk.find((f) => f.kind === 'goal-drift').title, /at risk/);
  const offTrack = checkIssue(baseIssue({}), [{ type: 'goal', id: 'goal-3', goal: { title: 'Cut errors', status: 'off-track' } }], people);
  assert.equal(offTrack.filter((f) => f.kind === 'goal-drift').length, 1);
  assert.match(offTrack.find((f) => f.kind === 'goal-drift').title, /off track/);
  assert.equal(offTrack.filter((f) => f.kind === 'goal-off-track').length, 0);
});

test('clean issue returns no findings', () => {
  const links = [{ type: 'page', id: 'page-2', page: { title: 'Spec', updatedAt: '2026-11-20T09:00:00.000Z' } }];
  const found = checkIssue(baseIssue({}), links, people);
  assert.equal(found.length, 0);
});

test('unavailable linked object becomes unavailable, never leaked content', () => {
  const links = [{ type: 'decision-page', id: 'page-9', page: null }];
  const found = checkIssue(baseIssue({}), links, people);
  assert.equal(found.filter((f) => f.kind === 'decision-unavailable').length, 1);
  assert.equal(JSON.stringify(found).includes('secret'), false);
});

test('project rollup counts issues, findings, and severity', () => {
  const project = {
    key: 'WAY',
    people,
    issues: [
      baseIssue({ key: 'WAY-1' }),
      baseIssue({ key: 'WAY-2', status: 'Blocked', statusCategory: 'indeterminate' }),
      baseIssue({ key: 'WAY-3' }),
    ],
    links: {
      'WAY-1': [{ type: 'decision-page', id: 'page-1', page: { title: 'Checkout decision', updatedAt: '2026-11-29T09:00:00.000Z' } }],
    },
  };
  const result = checkProject(project, NOW);
  assert.equal(result.issueCount, 3);
  assert.equal(result.openIssueCount, 3);
  assert.equal(result.findingCount, 2);
  assert.equal(result.healthScore, 88);
  assert.equal(result.bySeverity.high, 1);
  assert.equal(result.bySeverity.medium, 1);
  assert.equal(result.byKind['decision-drift'], 1);
  assert.equal(result.byKind['blocked-no-link'], 1);
  assert.equal(result.cleanIssueCount, 1);
  assert.equal(result.openCount, 2);
  assert.equal(result.openHealthScore, 88);
});

test('blocked-no-link fires when a blocked issue has no blocker link', () => {
  const found = checkIssue(baseIssue({ status: 'Blocked' }), [], people);
  assert.equal(found.filter((f) => f.kind === 'blocked-no-link').length, 1);
  const linked = checkIssue(baseIssue({ status: 'Blocked' }), [{ type: 'blocked-by', id: 'WAY-9', blockerKey: 'WAY-9', blockerStatus: 'In Progress' }], people);
  assert.equal(linked.filter((f) => f.kind === 'blocked-no-link').length, 0);
});

test('blocker-done fires when the linked blocker is already done', () => {
  const found = checkIssue(baseIssue({ status: 'Blocked' }), [{ type: 'blocked-by', id: 'WAY-9', blockerKey: 'WAY-9', blockerStatus: 'Done' }], people);
  assert.equal(found.filter((f) => f.kind === 'blocker-done').length, 1);
  assert.equal(found.find((f) => f.kind === 'blocker-done').severity, 'low');
  assert.equal(found.filter((f) => f.kind === 'blocked-no-link').length, 0);
});

test('goal-changed fires when the goal was updated after the issue', () => {
  const links = [{ type: 'goal', id: 'goal-2', goal: { title: 'Grow checkout conversion', status: 'on-track', updatedAt: '2026-11-29T09:00:00.000Z' } }];
  const found = checkIssue(baseIssue({}), links, people);
  assert.equal(found.filter((f) => f.kind === 'goal-changed').length, 1);
  assert.equal(found.filter((f) => f.kind === 'goal-drift').length, 0);
  const reviewed = checkIssue(baseIssue({ reviewedAfterGoalAt: '2026-11-29T10:00:00.000Z' }), links, people);
  assert.equal(reviewed.filter((f) => f.kind === 'goal-changed').length, 0);
});

test('cut checks never fire: orphaned, stale, blocked-quiet, overdue, due-soon', () => {
  // No owner at all, in progress untouched for 20 days, blocked with
  // no comment for 10 days, due date 10 days past, due in 2 days.
  // Every one of those used to fire. Now the same issue is clean:
  // each is a Jira filter, not cross-product drift.
  const worst = baseIssue({
    status: 'Blocked',
    updatedAt: '2026-11-10T09:00:00.000Z',
    lastCommentAt: '2026-11-10T09:00:00.000Z',
    dueDate: '2026-11-20T09:00:00.000Z',
    assigneeAccountId: null,
  });
  const found = checkIssue(worst, [{ type: 'blocked-by', id: 'WAY-9', blockerKey: 'WAY-9', blockerStatus: 'In Progress' }], people);
  assert.equal(found.length, 0);
  for (const kind of ['orphaned', 'stale', 'blocked-quiet', 'overdue', 'due-soon']) {
    assert.equal(found.filter((f) => f.kind === kind).length, 0, 'expected no ' + kind);
  }
  const soon = checkIssue(baseIssue({ dueDate: '2026-12-02T09:00:00.000Z' }), [], people);
  assert.equal(soon.filter((f) => f.kind === 'due-soon').length, 0);
  const noDate = checkIssue(baseIssue({ dueDate: null }), [], people);
  assert.equal(noDate.filter((f) => f.kind === 'no-due-date').length, 0);
  const silent = checkIssue(baseIssue({ lastCommentAt: null, createdAt: '2026-11-01T09:00:00.000Z' }), [], people);
  assert.equal(silent.filter((f) => f.kind === 'quiet').length, 0);
  const reopened = checkIssue(baseIssue({ reopenedAt: '2026-11-27T09:00:00.000Z', previousStatus: 'Done' }), [], people);
  assert.equal(reopened.filter((f) => f.kind === 'reopened').length, 0);
});

test('review state hides marked findings from the open list and lifts the open score', () => {
  const project = {
    key: 'WAY',
    people,
    issues: [
      baseIssue({ key: 'WAY-1' }),
      baseIssue({ key: 'WAY-2', status: 'Blocked', statusCategory: 'indeterminate' }),
      baseIssue({ key: 'WAY-3' }),
    ],
    links: {
      'WAY-1': [{ type: 'decision-page', id: 'page-1', page: { title: 'Checkout decision', updatedAt: '2026-11-29T09:00:00.000Z' } }],
    },
  };
  const marked = checkProject(project, NOW, { reviewState: { reviewed: ['WAY-1:decision-drift'], snoozed: ['WAY-2:blocked-no-link'] } });
  assert.equal(marked.findingCount, 2);
  assert.equal(marked.healthScore, 88);
  assert.equal(marked.openCount, 0);
  assert.equal(marked.openHealthScore, 100);
  assert.equal(marked.reviewedCount, 1);
  assert.equal(marked.snoozedCount, 1);
  const partial = checkProject(project, NOW, { reviewState: { reviewed: ['WAY-1:decision-drift'], snoozed: [] } });
  assert.equal(partial.openCount, 1);
  assert.equal(partial.openHealthScore, 96);
  // A mark for a finding that does not exist changes nothing, and
  // openCount can never go negative.
  const bogus = checkProject(project, NOW, { reviewState: { reviewed: ['WAY-9:nope', 'WAY-9:nope'], snoozed: ['WAY-9:nope'] } });
  assert.equal(bogus.openCount, 2);
  assert.equal(bogus.openHealthScore, 88);
});

test('readiness verdict follows the open findings', () => {
  assert.equal(readiness(96, []), 'Safe to ship');
  assert.equal(readiness(96, [{ severity: 'high' }]), 'Needs review');
  assert.equal(readiness(70, []), 'Needs review');
  assert.equal(readiness(56, [{ severity: 'high' }]), 'Needs review');
  assert.equal(readiness(24, [{ severity: 'high' }]), 'Blocked by drift');
});

test('findings sort worst first and health score weights severity', () => {
  const project = {
    key: 'WAY',
    people,
    issues: [
      baseIssue({ key: 'WAY-1' }),
      baseIssue({ key: 'WAY-2', status: 'Blocked', statusCategory: 'indeterminate' }),
      baseIssue({ key: 'WAY-3' }),
    ],
    links: {
      'WAY-1': [{ type: 'decision-page', id: 'page-1', page: { title: 'Checkout decision', updatedAt: '2026-11-29T09:00:00.000Z' } }],
    },
  };
  const result = checkProject(project, NOW);
  assert.equal(result.findings[0].severity, 'high');
  assert.equal(result.findings[result.findings.length - 1].severity, 'medium');
  // One high at 8 plus one medium at 4, from a clean 100.
  assert.equal(result.healthScore, 88);
});

test('sample fixture gives 9 findings across 14 issues', () => {
  const project = require('./../fixtures/sample-project.js');
  const result = checkProject(project, NOW);
  assert.equal(result.issueCount, 14);
  assert.equal(result.openIssueCount, 13);
  assert.equal(result.findingCount, 9);
  assert.equal(result.bySeverity.high, 3);
  assert.equal(result.bySeverity.medium, 4);
  assert.equal(result.bySeverity.low, 2);
  assert.equal(result.cleanIssueCount, 6);
  // 3 high at 8, 4 medium at 4, 2 low at 2: 100 minus 44.
  assert.equal(result.healthScore, 56);
  assert.equal(result.openCount, 9);
  assert.equal(result.openHealthScore, 56);
  assert.equal(result.findings[0].severity, 'high');
  assert.equal(result.findings[result.findings.length - 1].severity, 'low');
  for (const kind of ['decision-drift', 'decision-unavailable', 'missing-evidence', 'blocked-no-link', 'goal-drift', 'goal-changed', 'blocker-done', 'goal-unavailable']) {
    assert.ok(result.byKind[kind] >= 1, 'expected at least one ' + kind + ' finding');
  }
  assert.equal(result.byKind['goal-drift'], 2);
  assert.equal(result.byKind['goal-off-track'], undefined);
  assert.equal(result.byKind['no-due-date'], undefined);
  assert.equal(result.byKind.quiet, undefined);
  assert.equal(result.byKind.reopened, undefined);
  assert.equal(result.byKind.orphaned, undefined);
  assert.equal(result.byKind.stale, undefined);
  assert.equal(result.byKind['blocked-quiet'], undefined);
  assert.equal(result.byKind.overdue, undefined);
  assert.equal(result.byKind['due-soon'], undefined);
});

test('sample fixture counts never age, no check reads the current date', () => {
  const project = require('./../fixtures/sample-project.js');
  const later = checkProject(project, '2027-06-01T00:00:00.000Z');
  assert.equal(later.findingCount, 9);
  assert.equal(later.healthScore, 56);
  assert.equal(later.cleanIssueCount, 6);
});

test('sample clean fixture gives 0 findings and health 100', () => {
  const project = require('./../fixtures/sample-clean-project.js');
  const result = checkProject(project, NOW);
  assert.equal(result.issueCount, 8);
  assert.equal(result.findingCount, 0);
  assert.equal(result.bySeverity.high, 0);
  assert.equal(result.bySeverity.medium, 0);
  assert.equal(result.bySeverity.low, 0);
  assert.equal(result.healthScore, 100);
  assert.equal(result.cleanIssueCount, 8);
});

test('coverage counts what the audit actually read, on both fixtures', () => {
  const drift = checkProject(require('./../fixtures/sample-project.js'), NOW);
  assert.deepEqual(drift.coverage, {
    issuesChecked: 14,
    decisionsRead: 1,
    decisionsUnavailable: 1,
    goalsRead: 3,
    goalsUnavailable: 1,
    evidenceRead: 1,
    goalsAttempted: true,
  });
  const clean = checkProject(require('./../fixtures/sample-clean-project.js'), NOW);
  assert.deepEqual(clean.coverage, {
    issuesChecked: 8,
    decisionsRead: 1,
    decisionsUnavailable: 0,
    goalsRead: 1,
    goalsUnavailable: 0,
    evidenceRead: 3,
    goalsAttempted: true,
  });
});

test('a project with no linked decisions or goals is Partial check, never Safe to ship', () => {
  // Three clean issues, nothing linked, health 100, zero findings:
  // the audit ran, but it verified nothing against decisions or
  // goals, so a green verdict would be a lie.
  const project = {
    key: 'KAN',
    people,
    issues: [
      baseIssue({ key: 'KAN-1' }),
      baseIssue({ key: 'KAN-2' }),
      baseIssue({ key: 'KAN-3' }),
    ],
    links: {},
  };
  const result = checkProject(project, NOW);
  assert.equal(result.findingCount, 0);
  assert.equal(result.healthScore, 100);
  assert.equal(result.coverage.decisionsRead, 0);
  assert.equal(result.coverage.goalsRead, 0);
  assert.equal(readiness(result.openHealthScore, result.openFindings, result.coverage, { count: 0, high: 0 }), 'Partial check');
  // A goal that was read is enough to complete the check, even with
  // zero decisions linked is not: both sources are required.
  const withGoal = checkProject({
    key: 'KAN',
    people,
    issues: [baseIssue({ key: 'KAN-1' })],
    links: { 'KAN-1': [{ type: 'goal', id: 'goal-1', goal: { title: 'Ship', status: 'on-track' } }] },
  }, NOW);
  assert.equal(readiness(withGoal.openHealthScore, withGoal.openFindings, withGoal.coverage, { count: 0, high: 0 }), 'Partial check');
  const withBoth = checkProject({
    key: 'KAN',
    people,
    issues: [baseIssue({ key: 'KAN-1' })],
    links: {
      'KAN-1': [
        { type: 'decision-page', id: 'page-1', page: { title: 'Decision', updatedAt: '2026-11-20T09:00:00.000Z' } },
        { type: 'goal', id: 'goal-1', goal: { title: 'Ship', status: 'on-track' } },
      ],
    },
  }, NOW);
  assert.equal(readiness(withBoth.openHealthScore, withBoth.openFindings, withBoth.coverage, { count: 0, high: 0 }), 'Safe to ship');
});

test('a snoozed high-risk finding is Safe except N snoozed, never pure green', () => {
  // One high decision-drift finding, snoozed, with a decision and a
  // goal actually read so coverage is complete: the only thing
  // standing between the project and green is the snooze.
  const project = {
    key: 'KAN',
    people,
    issues: [baseIssue({ key: 'KAN-1' }), baseIssue({ key: 'KAN-2' })],
    links: {
      'KAN-1': [
        { type: 'decision-page', id: 'page-1', page: { title: 'Checkout decision', updatedAt: '2026-11-29T09:00:00.000Z' } },
        { type: 'goal', id: 'goal-1', goal: { title: 'Ship', status: 'on-track', updatedAt: '2026-11-20T09:00:00.000Z' } },
      ],
    },
  };
  const snoozed = checkProject(project, NOW, { reviewState: { reviewed: [], snoozed: ['KAN-1:decision-drift'] } });
  assert.equal(snoozed.findingCount, 1);
  assert.equal(snoozed.healthScore, 92);
  assert.equal(snoozed.openCount, 0);
  assert.equal(snoozed.openHealthScore, 100);
  assert.equal(snoozed.snoozedCount, 1);
  assert.equal(snoozed.snoozedHighCount, 1);
  assert.equal(
    readiness(snoozed.openHealthScore, snoozed.openFindings, snoozed.coverage, { count: snoozed.snoozedCount, high: snoozed.snoozedHighCount }),
    'Safe except 1 snoozed',
  );
  // A snoozed medium finding does not force the amber state: only a
  // snoozed high risk can game a broken release green.
  const mediumProject = {
    key: 'KAN',
    people,
    issues: [baseIssue({ key: 'KAN-1', status: 'Blocked' }), baseIssue({ key: 'KAN-2' })],
    links: {
      'KAN-2': [
        { type: 'decision-page', id: 'page-1', page: { title: 'Decision', updatedAt: '2026-11-20T09:00:00.000Z' } },
        { type: 'goal', id: 'goal-1', goal: { title: 'Ship', status: 'on-track' } },
      ],
    },
  };
  const medium = checkProject(mediumProject, NOW, { reviewState: { reviewed: [], snoozed: ['KAN-1:blocked-no-link'] } });
  assert.equal(medium.snoozedHighCount, 0);
  assert.equal(
    readiness(medium.openHealthScore, medium.openFindings, medium.coverage, { count: medium.snoozedCount, high: medium.snoozedHighCount }),
    'Safe to ship',
  );
});

test('incomplete coverage does not change Needs review or Blocked by drift', () => {
  // The Partial check guard only replaces a would-be Safe to ship.
  // A project with real drift keeps its real verdict, and the hero
  // still shows the coverage counts beside it.
  assert.equal(readiness(70, [], { decisionsRead: 0, goalsRead: 0 }, { count: 0, high: 0 }), 'Needs review');
  assert.equal(readiness(24, [{ severity: 'high' }], { decisionsRead: 0, goalsRead: 0 }, { count: 0, high: 0 }), 'Blocked by drift');
  assert.equal(readiness(100, [], undefined, undefined), 'Safe to ship');
});

test('coverageFor reports goals not attempted when the graph was never queried', () => {
  const { coverageFor } = require('./drift.js');
  const attempted = coverageFor({ issues: [baseIssue({})], links: {}, graphAttempted: true });
  assert.equal(attempted.goalsAttempted, true);
  const never = coverageFor({ issues: [baseIssue({})], links: {}, graphAttempted: false });
  assert.equal(never.goalsAttempted, false);
  assert.equal(never.goalsRead, 0);
});
