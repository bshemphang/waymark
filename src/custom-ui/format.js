// Waymark Custom UI, pure formatting helpers.
// No React, no browser APIs, no Forge calls, so this module is unit
// tested in plain Node. The React app in index.jsx renders what these
// functions return. Same copy and same rules as the UI Kit frontend,
// so the two surfaces never disagree on wording.

const severityTone = { high: 'danger', medium: 'warning', low: 'information' };

const kindLabels = {
  'decision-drift': 'Decision drift',
  'decision-unavailable': 'Decision unavailable',
  'blocked-no-link': 'Blocked, no blocker link',
  'blocker-done': 'Blocker is done',
  'missing-evidence': 'Missing evidence',
  'goal-drift': 'Goal drift',
  'goal-changed': 'Goal changed',
  'goal-unavailable': 'Goal unavailable',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function findingId(finding) {
  return finding.issueKey + ':' + finding.kind;
}

function shortDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate();
}

function daysBetween(a, b) {
  if (!a || !b) return null;
  return Math.floor((new Date(b) - new Date(a)) / (24 * 60 * 60 * 1000));
}

function plural(n, one, many) {
  return n === 1 ? '1 ' + one : n + ' ' + many;
}

// One plain sentence per finding, saying what drifted and why it
// matters. No raw keys, no ISO timestamps, no developer notes.
function evidenceText(finding) {
  const e = finding.evidence || {};
  switch (finding.kind) {
    case 'decision-drift': {
      const gap = daysBetween(e.issueUpdated, e.pageUpdated);
      return 'The decision was edited'
        + (gap !== null && gap > 0 ? ' ' + plural(gap, 'day', 'days') + ' after the issue was last updated' : ' after the issue was last updated')
        + (e.pageOwners && e.pageOwners.length > 0 ? '. Page owners: ' + e.pageOwners.join(', ') + '.' : '.');
    }
    case 'decision-unavailable':
      return 'The linked decision page cannot be read. It may be deleted, or you may not have access.';
    case 'goal-drift':
      return 'The goal is ' + (e.goalStatus || 'at risk') + ', and the work still reads as on track.';
    case 'goal-changed':
      return 'The goal was updated after the issue was last updated.';
    case 'goal-unavailable': {
      // One complete sentence. The stored reason used to read as its
      // own fragment ("Teamwork Graph could not be read"), which made
      // the card read truncated. The reason is folded into the
      // sentence; an old stored reason is mapped to the new wording,
      // and any other reason is lowercased into the clause.
      const raw = (e.reason || '').replace(/\.\s*$/, '');
      const clause = raw === 'Teamwork Graph could not be read' || raw === ''
        ? 'the Teamwork Graph could not be reached'
        : raw.charAt(0).toLowerCase() + raw.slice(1);
      return 'The linked goal cannot be read because ' + clause + '.';
    }
    case 'blocked-no-link':
      return 'Nothing linked says what is blocking this work.';
    case 'blocker-done':
      return 'The blocker is ' + (e.blockerStatus || 'done') + ', so this work can move again.';
    case 'missing-evidence':
      return 'No linked Confluence page, pull request, or deployment.';
    default:
      return finding.title || '';
  }
}

function readinessTone(readiness) {
  if (readiness === 'Safe to ship') return 'success';
  if (readiness === 'Needs review') return 'warning';
  if (readiness === 'Partial check') return 'warning';
  if (typeof readiness === 'string' && readiness.indexOf('Safe except') === 0) return 'warning';
  return 'danger';
}

// The release readiness verdict from the open findings only, the same
// formula the backend uses, so the page and Rovo never disagree.
// Coverage and snooze info are optional, so old callers keep the old
// behaviour: no coverage means the review is treated as complete,
// and no snooze info means nothing is snoozed. Incomplete coverage
// (no decision or no goal actually read) is Partial check, never
// Safe to ship. A snoozed high-risk finding is Safe except N
// snoozed, amber, never pure green.
function liveReadiness(openHealth, openFindings, coverage, snoozed) {
  const high = (openFindings || []).filter((f) => f.severity === 'high').length;
  const snoozedHigh = (snoozed && snoozed.high) || 0;
  if (openHealth >= 80 && high === 0) {
    const complete = !coverage || (coverage.decisionsRead > 0 && coverage.goalsRead > 0);
    if (!complete) return 'Partial check';
    if (snoozedHigh > 0) return 'Safe except ' + snoozedHigh + ' snoozed';
    return 'Safe to ship';
  }
  if (openHealth >= 50) return 'Needs review';
  return 'Blocked by drift';
}

// What the audit actually read, in one plain line. Goals that were
// never attempted, because the Teamwork Graph was not read, say so
// instead of claiming zero goals exist.
function coverageText(coverage) {
  if (!coverage) return null;
  const issues = plural(coverage.issuesChecked, 'Jira issue', 'Jira issues');
  const decisions = coverage.decisionsRead + ' linked ' + (coverage.decisionsRead === 1 ? 'decision' : 'decisions');
  const goals = coverage.goalsAttempted === false
    ? 'goals not checked'
    : coverage.goalsRead + ' ' + (coverage.goalsRead === 1 ? 'goal' : 'goals');
  return 'Checked ' + issues + ', ' + decisions + ', ' + goals;
}

// The review line under the hero: coverage first, then the finding
// counts. Never repeats the same zero three times. When linked
// objects could not be read, a second sentence names them.
function reviewSummary(review, openCount) {
  if (!review) return '';
  const coverage = coverageText(review.coverage);
  const findings = plural(review.findingCount, 'drift finding', 'drift findings');
  const open = review.findingCount === 0 ? '' : ', ' + plural(openCount, 'finding', 'findings') + ' still open';
  let line = (coverage ? coverage + ', ' : '') + findings + open + '.';
  const c = review.coverage;
  if (c && (c.decisionsUnavailable > 0 || c.goalsUnavailable > 0)) {
    const parts = [];
    if (c.decisionsUnavailable > 0) parts.push(plural(c.decisionsUnavailable, 'linked decision', 'linked decisions'));
    if (c.goalsUnavailable > 0) parts.push(plural(c.goalsUnavailable, 'linked goal', 'linked goals'));
    line += ' ' + parts.join(' and ') + ' could not be read.';
  }
  return line;
}

function openHealthScore(openFindings) {
  const list = openFindings || [];
  return Math.max(0, 100
    - 8 * list.filter((f) => f.severity === 'high').length
    - 4 * list.filter((f) => f.severity === 'medium').length
    - 2 * list.filter((f) => f.severity === 'low').length);
}

// The project picker: one sample dataset only. Jira ships a built-in
// example project, Billing System Dev (SAM1), which is a second,
// conflicting sample with its own live numbers. Waymark's one sample
// is the backend drift fixture, so SAM1 never appears as a picker
// option. The fixture key WAY is not a live project key and never
// appears in the live list either. The sample values are not project
// keys: picking one runs the fixture instead of a live review.
const SAMPLE_DEMO_VALUE = '__demo__';
const SAMPLE_CLEAN_VALUE = '__clean__';
const EXAMPLE_PROJECT_KEY = 'SAM1';

function isSampleValue(value) {
  return value === SAMPLE_DEMO_VALUE || value === SAMPLE_CLEAN_VALUE;
}

function livePickerProjects(projects) {
  return (projects || []).filter((p) => p && typeof p.key === 'string' && p.key !== EXAMPLE_PROJECT_KEY);
}

// Does one finding match a search query? Matches the issue key, the
// summary, and the linked decision or goal title, case-insensitive.
// An empty query matches everything.
function matchesFinding(finding, query) {
  if (!query || !String(query).trim()) return true;
  const q = String(query).trim().toLowerCase();
  const haystack = [
    finding.issueKey,
    finding.title,
    finding.evidence && finding.evidence.pageTitle,
    finding.evidence && finding.evidence.goalTitle,
  ].filter(Boolean).join(' ').toLowerCase();
  return haystack.includes(q);
}

// Date and time for the audit history list, same month style as the
// rest of the page, with the time so runs on the same day are
// distinguishable. Local time, because the history is read by the
// person running the audit. Falls back to null for a bad timestamp.
function historyDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + hours + ':' + minutes + ' ' + ampm;
}

// Trend label between the last two audit runs, with the point change.
// Null when there is only one run.
function trendLabel(runs) {
  if (!Array.isArray(runs) || runs.length < 2) return null;
  const prev = runs[runs.length - 2];
  const latest = runs[runs.length - 1];
  if (!prev || !latest) return null;
  const delta = latest.health - prev.health;
  if (delta > 0) return 'Health up ' + delta + ' since last run';
  if (delta < 0) return 'Health down ' + Math.abs(delta) + ' since last run';
  return 'Health unchanged since last run';
}

// The current audit as a Markdown report, ready to paste into
// Confluence or a release note. Client-side only: the text is built
// here and downloaded as a file, no backend call and no new scope.
function auditMarkdown(review, projectLabel, sourceLabel) {
  const open = (review && review.openFindings) || [];
  const all = (review && review.findings) || [];
  const health = review ? review.openHealthScore : 0;
  const verdict = liveReadiness(health, open, review && review.coverage, {
    count: (review && review.snoozedCount) || 0,
    high: (review && review.snoozedHighCount) || 0,
  });
  const lines = [];
  lines.push('# Waymark audit: ' + (projectLabel || 'Project'));
  lines.push('');
  lines.push('Source: ' + (sourceLabel || 'live') + '. Run: ' + new Date().toISOString().slice(0, 10) + '.');
  lines.push('');
  const coverage = review && review.coverage ? coverageText(review.coverage) + '.' : null;
  if (coverage) lines.push(coverage);
  if (review && review.snoozedCount > 0) {
    lines.push('Raw health: ' + review.healthScore + ' / 100. Open health: ' + health + ' / 100 (' + review.snoozedCount + ' snoozed).');
  }
  lines.push('Health: ' + health + ' / 100. Verdict: ' + verdict + '.');
  lines.push('Open findings: ' + open.length + ' of ' + all.length + ' total.');
  lines.push('');
  if (open.length === 0) {
    if (verdict === 'Partial check') {
      lines.push('No open findings, but the check was partial: no decisions or goals were read, so link them to verify release readiness.');
    } else {
      lines.push('No open findings. The project is aligned.');
    }
    lines.push('');
    return lines.join('\n');
  }
  for (const f of open) {
    lines.push('## ' + f.issueKey + ' ' + (kindLabels[f.kind] || f.kind) + ' (' + f.severity + ')');
    lines.push('');
    lines.push(evidenceText(f));
    lines.push('');
  }
  return lines.join('\n');
}

module.exports = {
  severityTone,
  kindLabels,
  findingId,
  shortDate,
  daysBetween,
  plural,
  evidenceText,
  readinessTone,
  liveReadiness,
  coverageText,
  reviewSummary,
  openHealthScore,
  SAMPLE_DEMO_VALUE,
  SAMPLE_CLEAN_VALUE,
  EXAMPLE_PROJECT_KEY,
  isSampleValue,
  livePickerProjects,
  matchesFinding,
  historyDate,
  trendLabel,
  auditMarkdown,
};
