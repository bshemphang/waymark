// Tests for src/custom-ui/format.js, the pure helpers behind the
// Custom UI frontend. Same wording rules as the UI Kit frontend, so
// both surfaces agree on copy, dates, and the verdict formula.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const format = require('./format.js');

test('plural uses the singular form only for exactly one', () => {
  assert.equal(format.plural(0, 'finding', 'findings'), '0 findings');
  assert.equal(format.plural(1, 'finding', 'findings'), '1 finding');
  assert.equal(format.plural(2, 'finding', 'findings'), '2 findings');
  assert.equal(format.plural(1, 'day', 'days'), '1 day');
  assert.equal(format.plural(3, 'day', 'days'), '3 days');
});

test('shortDate renders a UTC month and day, null for bad input', () => {
  assert.equal(format.shortDate('2026-11-29T09:00:00.000Z'), 'Nov 29');
  assert.equal(format.shortDate('2026-01-05T00:00:00.000Z'), 'Jan 5');
  assert.equal(format.shortDate(null), null);
  assert.equal(format.shortDate('not-a-date'), null);
});

test('daysBetween counts whole days, null when a date is missing', () => {
  assert.equal(format.daysBetween('2026-11-28T09:00:00.000Z', '2026-11-29T09:00:00.000Z'), 1);
  assert.equal(format.daysBetween('2026-11-20T09:00:00.000Z', '2026-11-29T09:00:00.000Z'), 9);
  assert.equal(format.daysBetween(null, '2026-11-29T09:00:00.000Z'), null);
});

test('evidenceText states the drift in one plain sentence per kind', () => {
  const drift = format.evidenceText({
    kind: 'decision-drift',
    evidence: { issueUpdated: '2026-11-28T09:00:00.000Z', pageUpdated: '2026-11-29T09:00:00.000Z', pageOwners: ['Maya'] },
  });
  assert.equal(drift, 'The decision was edited 1 day after the issue was last updated. Page owners: Maya.');
  assert.equal(
    format.evidenceText({ kind: 'goal-drift', evidence: { goalStatus: 'off-track' } }),
    'The goal is off-track, and the work still reads as on track.'
  );
  assert.equal(
    format.evidenceText({ kind: 'missing-evidence', evidence: {} }),
    'No linked Confluence page, pull request, or deployment.'
  );
  assert.equal(
    format.evidenceText({ kind: 'blocked-no-link', evidence: {} }),
    'Nothing linked says what is blocking this work.'
  );
});

test('openHealthScore uses the same 8-4-2 formula as the backend', () => {
  const high = { severity: 'high' };
  const medium = { severity: 'medium' };
  const low = { severity: 'low' };
  assert.equal(format.openHealthScore([]), 100);
  assert.equal(format.openHealthScore([high, high, high]), 76);
  assert.equal(format.openHealthScore([high, medium, low]), 86);
  assert.equal(format.openHealthScore(Array(20).fill(high)), 0);
});

test('liveReadiness matches the backend verdict thresholds', () => {
  assert.equal(format.liveReadiness(100, []), 'Safe to ship');
  assert.equal(format.liveReadiness(80, []), 'Safe to ship');
  assert.equal(format.liveReadiness(80, [{ severity: 'high' }]), 'Needs review');
  assert.equal(format.liveReadiness(79, []), 'Needs review');
  assert.equal(format.liveReadiness(50, []), 'Needs review');
  assert.equal(format.liveReadiness(49, []), 'Blocked by drift');
});

test('findingId is stable, issue key plus kind', () => {
  assert.equal(format.findingId({ issueKey: 'WAY-4', kind: 'decision-drift' }), 'WAY-4:decision-drift');
});

test('kindLabels covers all eight checks', () => {
  const kinds = ['decision-drift', 'decision-unavailable', 'blocked-no-link', 'blocker-done', 'missing-evidence', 'goal-drift', 'goal-changed', 'goal-unavailable'];
  for (const kind of kinds) {
    assert.ok(typeof format.kindLabels[kind] === 'string' && format.kindLabels[kind].length > 0, kind);
  }
});

test('livePickerProjects drops the built-in Jira example project and keeps the rest', () => {
  const list = [
    { key: 'KAN', name: 'Waymaker' },
    { key: 'SAM1', name: 'Billing System Dev' },
    { key: 'REL', name: 'Clean Release' },
  ];
  assert.deepEqual(format.livePickerProjects(list).map((p) => p.key), ['KAN', 'REL']);
  assert.deepEqual(format.livePickerProjects([]), []);
  assert.deepEqual(format.livePickerProjects(null), []);
});

test('matchesFinding searches key, summary, decision and goal titles', () => {
  const f = {
    issueKey: 'WAY-4',
    title: 'Checkout payment retries',
    evidence: { pageTitle: 'Payment retries decision', goalTitle: 'Launch checkout' },
  };
  assert.equal(format.matchesFinding(f, ''), true);
  assert.equal(format.matchesFinding(f, '  '), true);
  assert.equal(format.matchesFinding(f, 'way-4'), true);
  assert.equal(format.matchesFinding(f, 'PAYMENT'), true);
  assert.equal(format.matchesFinding(f, 'launch checkout'), true);
  assert.equal(format.matchesFinding(f, 'refund'), false);
  assert.equal(format.matchesFinding({ issueKey: 'WAY-1', title: 'x', evidence: {} }, 'way-1'), true);
});

test('trendLabel reports up, down, flat, and null for one run', () => {
  assert.equal(format.trendLabel([{ health: 50 }, { health: 56 }]), 'Health up 6 since last run');
  assert.equal(format.trendLabel([{ health: 56 }, { health: 50 }]), 'Health down 6 since last run');
  assert.equal(format.trendLabel([{ health: 56 }, { health: 56 }]), 'Health unchanged since last run');
  assert.equal(format.trendLabel([{ health: 56 }]), null);
  assert.equal(format.trendLabel([]), null);
});

test('historyDate shows the date and the time, so same-day runs are distinguishable', () => {
  // The time is local, so the test checks the shape and the date
  // part, not a hardcoded clock reading.
  const out = format.historyDate('2026-12-04T09:00:00.000Z');
  assert.match(out, /^Dec 4, \d{1,2}:\d{2} (AM|PM)$/);
  assert.equal(format.historyDate(null), null);
  assert.equal(format.historyDate('not a date'), null);
});

test('evidenceText for goal-unavailable is one complete sentence', () => {
  assert.equal(
    format.evidenceText({ kind: 'goal-unavailable', evidence: { reason: 'the Teamwork Graph could not be reached' } }),
    'The linked goal cannot be read because the Teamwork Graph could not be reached.',
  );
  assert.equal(
    format.evidenceText({ kind: 'goal-unavailable', evidence: { reason: 'Teamwork Graph could not be read' } }),
    'The linked goal cannot be read because the Teamwork Graph could not be reached.',
  );
  assert.equal(
    format.evidenceText({ kind: 'goal-unavailable', evidence: {} }),
    'The linked goal cannot be read because the Teamwork Graph could not be reached.',
  );
});

test('auditMarkdown reports health, verdict, and each open finding', () => {
  const review = {
    openHealthScore: 56,
    findings: [
      { issueKey: 'WAY-1', kind: 'goal-drift', severity: 'high', title: 't', evidence: { goalStatus: 'at risk' } },
      { issueKey: 'WAY-2', kind: 'missing-evidence', severity: 'medium', title: 't', evidence: {} },
    ],
    openFindings: [
      { issueKey: 'WAY-1', kind: 'goal-drift', severity: 'high', title: 't', evidence: { goalStatus: 'at risk' } },
    ],
  };
  const md = format.auditMarkdown(review, 'Checkout Launch', 'live');
  assert.ok(md.includes('# Waymark audit: Checkout Launch'));
  assert.ok(md.includes('Health: 56 / 100. Verdict: Needs review.'));
  assert.ok(md.includes('Open findings: 1 of 2 total.'));
  assert.ok(md.includes('## WAY-1 Goal drift (high)'));
  assert.ok(md.includes('The goal is at risk'));
  assert.ok(!md.includes('WAY-2'));
});

test('auditMarkdown celebrates an all-clear project', () => {
  const md = format.auditMarkdown({ openHealthScore: 100, findings: [], openFindings: [] }, 'Clean Release', 'live');
  assert.ok(md.includes('Health: 100 / 100. Verdict: Safe to ship.'));
  assert.ok(md.includes('No open findings. The project is aligned.'));
});

test('sample picker values are not project keys', () => {
  assert.equal(format.isSampleValue(format.SAMPLE_DEMO_VALUE), true);
  assert.equal(format.isSampleValue(format.SAMPLE_CLEAN_VALUE), true);
  assert.equal(format.isSampleValue('KAN'), false);
  assert.equal(format.isSampleValue('WAY'), false);
  assert.equal(format.isSampleValue(''), false);
  assert.notEqual(format.SAMPLE_DEMO_VALUE, format.SAMPLE_CLEAN_VALUE);
});

test('liveReadiness mirrors the backend: Partial check and Safe except N snoozed', () => {
  const complete = { decisionsRead: 1, goalsRead: 1 };
  const empty = { decisionsRead: 0, goalsRead: 0 };
  assert.equal(format.liveReadiness(100, [], complete, { count: 0, high: 0 }), 'Safe to ship');
  assert.equal(format.liveReadiness(100, [], empty, { count: 0, high: 0 }), 'Partial check');
  assert.equal(format.liveReadiness(100, [], { decisionsRead: 1, goalsRead: 0 }, { count: 0, high: 0 }), 'Partial check');
  assert.equal(format.liveReadiness(100, [], complete, { count: 1, high: 1 }), 'Safe except 1 snoozed');
  assert.equal(format.liveReadiness(100, [], complete, { count: 2, high: 2 }), 'Safe except 2 snoozed');
  assert.equal(format.liveReadiness(100, [], complete, { count: 1, high: 0 }), 'Safe to ship');
  assert.equal(format.liveReadiness(70, [], empty, { count: 0, high: 0 }), 'Needs review');
  assert.equal(format.liveReadiness(24, [{ severity: 'high' }], empty, { count: 0, high: 0 }), 'Blocked by drift');
  // No coverage and no snooze info keeps the old behaviour.
  assert.equal(format.liveReadiness(100, []), 'Safe to ship');
  assert.equal(format.liveReadiness(56, [{ severity: 'high' }]), 'Needs review');
});

test('readinessTone maps the new verdicts to warning, never success', () => {
  assert.equal(format.readinessTone('Safe to ship'), 'success');
  assert.equal(format.readinessTone('Partial check'), 'warning');
  assert.equal(format.readinessTone('Safe except 1 snoozed'), 'warning');
  assert.equal(format.readinessTone('Safe except 2 snoozed'), 'warning');
  assert.equal(format.readinessTone('Needs review'), 'warning');
  assert.equal(format.readinessTone('Blocked by drift'), 'danger');
});

test('coverageText states what was actually read, and when goals were not checked', () => {
  assert.equal(
    format.coverageText({ issuesChecked: 3, decisionsRead: 0, goalsRead: 0, goalsAttempted: true }),
    'Checked 3 Jira issues, 0 linked decisions, 0 goals',
  );
  assert.equal(
    format.coverageText({ issuesChecked: 1, decisionsRead: 1, goalsRead: 1, goalsAttempted: true }),
    'Checked 1 Jira issue, 1 linked decision, 1 goal',
  );
  assert.equal(
    format.coverageText({ issuesChecked: 3, decisionsRead: 0, goalsRead: 0, goalsAttempted: false }),
    'Checked 3 Jira issues, 0 linked decisions, goals not checked',
  );
  assert.equal(format.coverageText(null), null);
});

test('reviewSummary is one line of real counts, never the same zero three times', () => {
  const kan = {
    findingCount: 0,
    coverage: { issuesChecked: 3, decisionsRead: 0, decisionsUnavailable: 0, goalsRead: 0, goalsUnavailable: 0, evidenceRead: 0, goalsAttempted: true },
  };
  assert.equal(
    format.reviewSummary(kan, 0),
    'Checked 3 Jira issues, 0 linked decisions, 0 goals, 0 drift findings.',
  );
  const drift = {
    findingCount: 9,
    coverage: { issuesChecked: 14, decisionsRead: 1, decisionsUnavailable: 1, goalsRead: 3, goalsUnavailable: 1, evidenceRead: 1, goalsAttempted: true },
  };
  assert.equal(
    format.reviewSummary(drift, 9),
    'Checked 14 Jira issues, 1 linked decision, 3 goals, 9 drift findings, 9 findings still open. 1 linked decision and 1 linked goal could not be read.',
  );
  const unchecked = {
    findingCount: 0,
    coverage: { issuesChecked: 3, decisionsRead: 0, decisionsUnavailable: 0, goalsRead: 0, goalsUnavailable: 0, evidenceRead: 0, goalsAttempted: false },
  };
  assert.equal(
    format.reviewSummary(unchecked, 0),
    'Checked 3 Jira issues, 0 linked decisions, goals not checked, 0 drift findings.',
  );
  assert.equal(format.reviewSummary(null, 0), '');
});

test('auditMarkdown reports coverage and a partial all-clear honestly', () => {
  const partial = {
    openHealthScore: 100,
    healthScore: 100,
    snoozedCount: 0,
    snoozedHighCount: 0,
    findings: [],
    openFindings: [],
    coverage: { issuesChecked: 3, decisionsRead: 0, goalsRead: 0, goalsAttempted: true },
  };
  const md = format.auditMarkdown(partial, 'Waymaker', 'live');
  assert.ok(md.includes('Health: 100 / 100. Verdict: Partial check.'));
  assert.ok(md.includes('Checked 3 Jira issues, 0 linked decisions, 0 goals.'));
  assert.ok(md.includes('No open findings, but the check was partial'));
  assert.ok(!md.includes('The project is aligned.'));
  const snoozed = {
    openHealthScore: 100,
    healthScore: 92,
    snoozedCount: 1,
    snoozedHighCount: 1,
    findings: [{ issueKey: 'KAN-1', kind: 'decision-drift', severity: 'high', title: 't', evidence: {} }],
    openFindings: [],
    coverage: { issuesChecked: 2, decisionsRead: 1, goalsRead: 1, goalsAttempted: true },
  };
  const md2 = format.auditMarkdown(snoozed, 'Waymaker', 'live');
  assert.ok(md2.includes('Verdict: Safe except 1 snoozed.'));
  assert.ok(md2.includes('Raw health: 92 / 100. Open health: 100 / 100 (1 snoozed).'));
});
