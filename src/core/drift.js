// Waymark core drift logic.
// Pure JavaScript, no Forge imports, so it runs in plain Node for tests.
// Inputs are plain objects shaped like Jira issues, Confluence pages,
// Teamwork Graph links, and people. Outputs are findings with evidence.
// No network, no LLM, no auto change to Jira. A finding is a review
// prompt, never a decision made for the user.
//
// Eight checks, every one of them cross-product drift, nothing a Jira
// filter or a three-line automation rule could do on its own:
//   decision-drift, decision-unavailable, blocked-no-link,
//   blocker-done, missing-evidence, goal-drift, goal-changed,
//   goal-unavailable.
// Cut in the rebuild round: orphaned, stale, blocked-quiet, overdue,
// due-soon. Each of those is a single-product Jira filter, assignee
// empty, untouched for days, blocked and quiet, due date passed, due
// soon, and Jira already answers them. Waymark keeps only drift that
// needs two or three products to see: a decision that changed after
// the work, a goal that moved after the work, evidence missing on
// finished work, and a blocked issue with no live blocker.
// Dropped earlier: no-due-date, quiet, and reopened. goal-off-track
// folded into goal-drift: one check, with the label saying at risk
// or off track.

// Health score weights: a drift heavy demo project scores low on purpose.
// High findings cost 8, medium 4, low 2, floor 0, so the number is honest.
const HEALTH_WEIGHTS = { high: 8, medium: 4, low: 2 };

const DONE_NAMES = new Set(['done', 'closed', 'resolved']);

function healthScore(bySeverity) {
  const cost = HEALTH_WEIGHTS.high * (bySeverity.high || 0)
    + HEALTH_WEIGHTS.medium * (bySeverity.medium || 0)
    + HEALTH_WEIGHTS.low * (bySeverity.low || 0);
  return Math.max(0, 100 - cost);
}

function severityRank(severity) {
  return severity === 'high' ? 0 : severity === 'medium' ? 1 : 2;
}

function isUnavailable(value) {
  return value === null || value === undefined || value === 'unavailable';
}

function makeFinding(kind, severity, issueKey, title, evidence, nextStep) {
  return { kind, severity, issueKey, title, evidence, nextStep };
}

// Status helpers. Jira statusCategory is the reliable signal: new,
// indeterminate, done. The status name is the fallback for data that
// has no category, such as the demo fixture. Custom workflows name
// their statuses freely, so names are matched loosely, never exactly.
function statusName(issue) {
  return String(issue.status || '').toLowerCase();
}

function statusCategory(issue) {
  return String(issue.statusCategory || '').toLowerCase();
}

function isDone(issue) {
  if (statusCategory(issue) === 'done') return true;
  return DONE_NAMES.has(statusName(issue));
}

function isBlocked(issue) {
  return statusName(issue) === 'blocked' || statusName(issue).includes('block');
}

function isInReview(issue) {
  return statusName(issue) === 'in review' || statusName(issue).includes('review');
}

// Check one issue against its linked pages and graph links.
// No check here needs the current date: drift is always a comparison
// between two real dates or statuses in the data, never an age, so a
// review of the same data gives the same findings on any day.
function checkIssue(issue, links, people) {
  const findings = [];
  const key = issue.key || 'unknown';
  const done = isDone(issue);
  const blocked = isBlocked(issue);
  const allLinks = links || [];

  // 1. Decision drift: a linked Confluence decision page changed after
  // the issue was last updated, and nobody re-reviewed the issue.
  // Only open work: a finished issue does not need to chase a decision.
  if (!done) {
    for (const link of allLinks) {
      if (link.type !== 'decision-page') continue;
      if (isUnavailable(link.page)) {
        findings.push(makeFinding(
          'decision-unavailable', 'medium', key,
          'Linked decision cannot be read',
          { linkId: link.id || null, reason: 'permission or deleted page', issueUpdated: issue.updatedAt || null },
          'Ask someone with access to confirm the decision still stands.'
        ));
        continue;
      }
      const pageUpdated = link.page.updatedAt;
      const issueUpdated = issue.updatedAt;
      if (pageUpdated && issueUpdated && new Date(pageUpdated) > new Date(issueUpdated) && !issue.reviewedAfterDecisionAt) {
        findings.push(makeFinding(
          'decision-drift', 'high', key,
          'Decision changed after this work was last updated',
          {
            pageTitle: link.page.title || null,
            pageUpdated,
            pageAuthor: link.page.author || null,
            pageOwners: link.page.owners || null,
            pageVersion: link.page.versionNumber || null,
            issueUpdated,
            pageUrl: link.page.url || null,
          },
          'Re-read the decision page, then mark the issue reviewed or update the plan.'
        ));
      }
    }
  }

  // 2. Blocked linkage: no blocker link at all, or the linked blocker
  // is already done, which means this issue is ready to unblock. A
  // blocked issue with a live blocker is not drift, so it stays quiet.
  if (blocked) {
    const blockerLinks = allLinks.filter((l) => l.type === 'blocked-by');
    if (blockerLinks.length === 0) {
      findings.push(makeFinding(
        'blocked-no-link', 'medium', key,
        'Blocked but no linked blocker issue',
        { status: issue.status, issueUpdated: issue.updatedAt || null },
        'Link the issue or decision that is blocking this work.'
      ));
    } else {
      for (const link of blockerLinks) {
        const blockerStatus = String(link.blockerStatus || '').toLowerCase();
        if (DONE_NAMES.has(blockerStatus) || blockerStatus === 'done') {
          findings.push(makeFinding(
            'blocker-done', 'low', key,
            'Blocker is done, ready to unblock',
            { blockerKey: link.blockerKey || link.id || null, blockerStatus: link.blockerStatus || null, issueUpdated: issue.updatedAt || null },
            'Move this issue back into progress, or close it if the work is no longer needed.'
          ));
        }
      }
    }
  }

  // 3. Missing evidence: in review or done with no linked Confluence
  // page, pull request, or deployment. A generic Jira "relates to"
  // link does not count: the live read verifies real pull requests
  // and deployments through the Teamwork Graph, so only real evidence
  // clears this check.
  if (isInReview(issue) || done) {
    const hasRealEvidence = allLinks.some((l) => l.type === 'page'
      || l.type === 'decision-page'
      || l.type === 'pull-request'
      || l.type === 'deployment');
    if (!hasRealEvidence) {
      findings.push(makeFinding(
        'missing-evidence', 'medium', key,
        'No linked page, pull request, or deployment as evidence',
        { status: issue.status, issueUpdated: issue.updatedAt || null },
        'Link the Confluence page, pull request, or deployment before marking it ready.'
      ));
    }
  }

  // 4. Goal drift: the linked Teamwork Graph goal is at risk or off
  // track, while the issue still reads as on track. One check, with
  // the label saying which state the goal is in.
  for (const link of allLinks) {
    if (link.type !== 'goal') continue;
    if (isUnavailable(link.goal)) {
      findings.push(makeFinding(
        'goal-unavailable', 'low', key,
        'Linked goal cannot be read',
        { linkId: link.id || null, reason: link.goalUnavailableReason || 'the Teamwork Graph could not be reached', issueUpdated: issue.updatedAt || null },
        'Check the goal in the Teamwork Graph when you have access.'
      ));
      continue;
    }
    const goalStatus = String(link.goal.status || '').toLowerCase().replace('-', '');
    if ((goalStatus === 'atrisk' || goalStatus === 'offtrack') && issue.onTrack !== false) {
      const stateLabel = goalStatus === 'atrisk' ? 'at risk' : 'off track';
      findings.push(makeFinding(
        'goal-drift', 'high', key,
        'Linked goal is ' + stateLabel + ' but this work still reads as on track',
        {
          goalTitle: link.goal.title,
          goalStatus: link.goal.status,
          goalUrl: link.goal.url || null,
          goalUpdatedAt: link.goal.updatedAt || null,
          issueUpdated: issue.updatedAt || null,
        },
        'Check the goal update, then update the issue status or plan.'
      ));
    }
    // 5. Goal changed: the linked goal was updated after the issue,
    // and nobody re-reviewed the issue against the new goal state.
    if (link.goal.updatedAt && issue.updatedAt && new Date(link.goal.updatedAt) > new Date(issue.updatedAt) && !issue.reviewedAfterGoalAt) {
      findings.push(makeFinding(
        'goal-changed', 'medium', key,
        'Linked goal changed after this work was last updated',
        {
          goalTitle: link.goal.title,
          goalUpdated: link.goal.updatedAt,
          issueUpdated: issue.updatedAt,
          goalUrl: link.goal.url || null,
        },
        'Re-read the goal update, then mark the issue reviewed or update the plan.'
      ));
    }
  }

  return findings;
}

// Coverage: what the audit actually read, counted from the links the
// live source or the fixture supplied. A decision counts as read only
// when its page object came back; a goal only when its goal object
// came back; evidence only for a real pull request or deployment
// link. A link whose object is 'unavailable' counts as attempted but
// unread. goalsAttempted is false only when the Teamwork Graph was
// never queried at all, which the live source reports when it has no
// site id. Fixtures and tests leave it unset, which means attempted.
function coverageFor(project) {
  const coverage = {
    issuesChecked: (project.issues || []).length,
    decisionsRead: 0,
    decisionsUnavailable: 0,
    goalsRead: 0,
    goalsUnavailable: 0,
    evidenceRead: 0,
    goalsAttempted: project.graphAttempted !== false,
  };
  const links = project.links || {};
  for (const key of Object.keys(links)) {
    for (const link of links[key] || []) {
      if (link.type === 'decision-page') {
        if (isUnavailable(link.page)) coverage.decisionsUnavailable += 1;
        else coverage.decisionsRead += 1;
      } else if (link.type === 'goal') {
        if (isUnavailable(link.goal)) coverage.goalsUnavailable += 1;
        else coverage.goalsRead += 1;
      } else if (link.type === 'pull-request' || link.type === 'deployment') {
        coverage.evidenceRead += 1;
      }
    }
  }
  return coverage;
}

// A review is complete only when at least one decision and at least
// one goal were actually read. A project with no linked decisions or
// no readable goals has not been verified against them, so it can
// never be called Safe to ship, however clean its issues look.
function coverageComplete(coverage) {
  if (!coverage) return true;
  return coverage.decisionsRead > 0 && coverage.goalsRead > 0;
}
// Stable identity for one finding, so a reviewed or snoozed mark
// survives a new review run. One finding per kind per issue exists
// in the core, so issue key plus kind is unique.
function findingId(finding) {
  return finding.issueKey + ':' + finding.kind;
}

// Review one project. options.reviewState carries the stored marks,
// already expiry filtered by the backend: { reviewed: [ids],
// snoozed: [ids] }. The raw findings and health score never change,
// so a mark cannot hide a problem from the record. openFindings and
// openHealthScore are the working view: what still needs a person.
function checkProject(project, nowIso, options) {
  const all = [];
  let cleanIssueCount = 0;
  let openIssueCount = 0;
  for (const issue of project.issues || []) {
    if (!isDone(issue)) openIssueCount += 1;
    const links = (project.links || {})[issue.key] || [];
    const found = checkIssue(issue, links, project.people || {});
    if (found.length === 0) cleanIssueCount += 1;
    all.push(...found);
  }
  // Worst first, then by issue key, then by kind, so the review list
  // reads in priority order without the frontend having to sort it.
  all.sort((a, b) => severityRank(a.severity) - severityRank(b.severity)
    || String(a.issueKey).localeCompare(String(b.issueKey))
    || String(a.kind).localeCompare(String(b.kind)));
  const bySeverity = { high: 0, medium: 0, low: 0 };
  const byKind = {};
  for (const f of all) {
    bySeverity[f.severity] += 1;
    byKind[f.kind] = (byKind[f.kind] || 0) + 1;
  }
  const state = (options && options.reviewState) || {};
  const reviewedSet = new Set(Array.isArray(state.reviewed) ? state.reviewed : []);
  const snoozedSet = new Set(Array.isArray(state.snoozed) ? state.snoozed : []);
  // openCount is computed by filtering, so it can never double
  // subtract or go negative.
  const openFindings = all.filter((f) => !reviewedSet.has(findingId(f)) && !snoozedSet.has(findingId(f)));
  const openBySeverity = { high: 0, medium: 0, low: 0 };
  for (const f of openFindings) openBySeverity[f.severity] += 1;
  const snoozedFindings = all.filter((f) => snoozedSet.has(findingId(f)));
  const snoozedHighCount = snoozedFindings.filter((f) => f.severity === 'high').length;
  return {
    projectKey: project.key || 'unknown',
    checkedAt: nowIso || new Date().toISOString(),
    issueCount: (project.issues || []).length,
    openIssueCount,
    findingCount: all.length,
    cleanIssueCount,
    coverage: coverageFor(project),
    healthScore: healthScore(bySeverity),
    openCount: openFindings.length,
    openHealthScore: healthScore(openBySeverity),
    reviewedCount: all.filter((f) => reviewedSet.has(findingId(f))).length,
    snoozedCount: snoozedFindings.length,
    snoozedHighCount,
    bySeverity,
    byKind,
    findings: all,
    openFindings,
  };
}

// Release readiness, from the open findings only. The same verdict
// drives the project page header and the Rovo answer, so they agree.
// Two honesty guards, both opt-in by argument so old callers keep
// the old behaviour when they pass no coverage or snooze info:
// - Incomplete coverage (no decision or no goal actually read) can
//   never be Safe to ship. It is Partial check instead: the audit
//   ran, but it did not verify the work against decisions and goals.
// - A snoozed high-risk finding can never be pure green Safe to
//   ship. It is Safe except N snoozed instead, amber, so a snooze
//   cannot silently game a broken release green.
function readiness(openHealthScore, openFindings, coverage, snoozed) {
  const high = (openFindings || []).filter((f) => f.severity === 'high').length;
  const snoozedHigh = (snoozed && snoozed.high) || 0;
  if (openHealthScore >= 80 && high === 0) {
    if (!coverageComplete(coverage)) return 'Partial check';
    if (snoozedHigh > 0) return 'Safe except ' + snoozedHigh + ' snoozed';
    return 'Safe to ship';
  }
  if (openHealthScore >= 50) return 'Needs review';
  return 'Blocked by drift';
}

module.exports = {
  checkIssue,
  checkProject,
  coverageFor,
  coverageComplete,
  healthScore,
  readiness,
  findingId,
};
