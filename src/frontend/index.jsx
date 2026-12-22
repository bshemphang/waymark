import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box, Button, EmptyState, Heading, Inline, Link,
  Lozenge, SectionMessage, Select, Spinner, Stack, Text, Textfield, Toggle,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';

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

// How long ago the check ran, in plain words. A stale check says so
// instead of pretending to be fresh.
function lastCheckedText(iso) {
  if (!iso) return '';
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms) || ms < 0) return 'just now';
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + 'm ago';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + 'h ago';
  return shortDate(iso);
}

// One plain sentence per finding, saying what drifted and why it
// matters. The artifact chain above it names the linked objects;
// this line states the drift itself. No raw keys, no ISO timestamps,
// no developer notes.
function evidenceRows(finding) {
  const e = finding.evidence || {};
  switch (finding.kind) {
    case 'decision-drift': {
      const gap = daysBetween(e.issueUpdated, e.pageUpdated);
      return [{ text: 'The decision was edited'
        + (gap !== null && gap > 0 ? ' ' + plural(gap, 'day', 'days') + ' after the issue was last updated' : ' after the issue was last updated')
        + (e.pageOwners && e.pageOwners.length > 0 ? '. Page owners: ' + e.pageOwners.join(', ') + '.' : '.') }];
    }
    case 'decision-unavailable':
      return [{ text: 'The linked decision page cannot be read. It may be deleted, or you may not have access.' }];
    case 'goal-drift':
      return [{ text: 'The goal is ' + (e.goalStatus || 'at risk') + ', and the work still reads as on track.' }];
    case 'goal-changed':
      return [{ text: 'The goal was updated after the issue was last updated.' }];
    case 'goal-unavailable': {
      // One complete sentence, same wording as the Custom UI: the
      // old fragment ("Teamwork Graph could not be read") read
      // truncated on the card.
      const raw = (e.reason || '').replace(/\.\s*$/, '');
      const clause = raw === 'Teamwork Graph could not be read' || raw === ''
        ? 'the Teamwork Graph could not be reached'
        : raw.charAt(0).toLowerCase() + raw.slice(1);
      return [{ text: 'The linked goal cannot be read because ' + clause + '.' }];
    }
    case 'blocked-no-link':
      return [{ text: 'Nothing linked says what is blocking this work.' }];
    case 'blocker-done':
      return [{ text: 'The blocker is ' + (e.blockerStatus || 'done') + ', so this work can move again.' }];
    case 'missing-evidence':
      return [{ text: 'No linked Confluence page, pull request, or deployment.' }];
    default:
      return [{ text: finding.title || '' }];
  }
}

function readinessTone(readiness) {
  if (readiness === 'Safe to ship') return 'success';
  if (readiness === 'Needs review') return 'warning';
  return 'danger';
}

// One artifact in the drift trace: a small label, the linked object,
// and its date. Labels keep the chain readable when a link is missing.
function Artifact({ label, children, detail }) {
  return (
    <Stack space="space.050">
      <Text size="small">{label}</Text>
      {children}
      {detail && <Text size="small">{detail}</Text>}
    </Stack>
  );
}

function Arrow() {
  return <Text>→</Text>;
}

// The signature moment: the three connected Atlassian artifacts side
// by side, issue, then drift, then the decision or goal it drifted
// from. A flat table row cannot show this; the chain is the finding.
function ArtifactChain({ finding, siteUrl }) {
  const e = finding.evidence || {};
  const issueUrl = finding.issueUrl || (siteUrl ? siteUrl + '/browse/' + finding.issueKey : null);
  const issueDetail = e.issueUpdated ? 'Updated ' + (shortDate(e.issueUpdated) || 'recently') : null;
  const issue = (
    <Artifact label="Jira issue" detail={issueDetail}>
      {issueUrl ? <Link href={issueUrl} openNewTab>{finding.issueKey}</Link> : <Text>{finding.issueKey}</Text>}
    </Artifact>
  );
  const drift = (
    <Artifact label="Drift" detail={null}>
      <Text>{kindLabels[finding.kind] || finding.kind}</Text>
    </Artifact>
  );
  let other = null;
  if (finding.kind === 'decision-drift') {
    const detail = 'Edited ' + (shortDate(e.pageUpdated) || 'recently')
      + (e.pageAuthor ? ' by ' + e.pageAuthor : '')
      + (e.pageVersion ? ', version ' + e.pageVersion : '');
    other = (
      <Artifact label="Confluence decision" detail={detail}>
        {e.pageUrl ? <Link href={e.pageUrl} openNewTab>{e.pageTitle || 'Decision page'}</Link> : <Text>{e.pageTitle || 'Decision page'}</Text>}
      </Artifact>
    );
  } else if (finding.kind === 'decision-unavailable') {
    other = (
      <Artifact label="Confluence decision" detail="Cannot be read">
        <Text>Linked decision page</Text>
      </Artifact>
    );
  } else if (finding.kind === 'goal-drift' || finding.kind === 'goal-changed') {
    const detail = (finding.kind === 'goal-drift' ? (e.goalStatus || 'at risk') + ', ' : '')
      + 'Updated ' + (shortDate(e.goalUpdatedAt) || 'recently');
    other = (
      <Artifact label="Teamwork Graph goal" detail={detail}>
        {e.goalUrl ? <Link href={e.goalUrl} openNewTab>{e.goalTitle || 'Goal'}</Link> : <Text>{e.goalTitle || 'Goal'}</Text>}
      </Artifact>
    );
  } else if (finding.kind === 'goal-unavailable') {
    other = (
      <Artifact label="Teamwork Graph goal" detail="Cannot be read">
        <Text>Linked goal</Text>
      </Artifact>
    );
  } else if (finding.kind === 'blocked-no-link') {
    other = (
      <Artifact label="Blocker" detail="No blocker linked">
        <Text>Nothing linked</Text>
      </Artifact>
    );
  } else if (finding.kind === 'blocker-done') {
    const blockerUrl = e.blockerKey && siteUrl ? siteUrl + '/browse/' + e.blockerKey : null;
    other = (
      <Artifact label="Blocker" detail={e.blockerStatus || 'Done'}>
        {blockerUrl ? <Link href={blockerUrl} openNewTab>{e.blockerKey}</Link> : <Text>{e.blockerKey || 'Blocker'}</Text>}
      </Artifact>
    );
  } else if (finding.kind === 'missing-evidence') {
    other = (
      <Artifact label="Evidence" detail={e.status || ''}>
        <Text>No page, pull request, or deployment</Text>
      </Artifact>
    );
  }
  return (
    <Inline space="space.150" alignBlock="center" shouldWrap>
      {issue}
      <Arrow />
      {drift}
      {other && <Arrow />}
      {other}
    </Inline>
  );
}

// One finding as a drift trace card: severity, kind, issue link,
// the artifact chain, one plain sentence, the next step, and the
// actions. Verify alignment marks the finding reviewed, which moves
// the health score; snooze hides it for 7 days. A snoozed finding
// shows Unsnooze instead, so a snooze is always reversible.
function DriftTraceCard({ finding, siteUrl, verified, snoozed, onVerify, onSnooze, onUnsnooze }) {
  return (
    <Box padding="space.200" backgroundColor="color.background.neutral">
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={severityTone[finding.severity] || 'default'}>{finding.severity}</Lozenge>
          <Text>{kindLabels[finding.kind] || finding.kind}</Text>
          {snoozed && <Text>Snoozed</Text>}
        </Inline>
        <Text>{finding.title}</Text>
        <ArtifactChain finding={finding} siteUrl={siteUrl} />
        {evidenceRows(finding).map((row, j) => (
          <Text key={j}>{row.text}</Text>
        ))}
        <Text>{'Next step: ' + finding.nextStep}</Text>
        <Inline space="space.100">
          {snoozed ? (
            <Button appearance="default" onClick={onUnsnooze}>Unsnooze</Button>
          ) : (
            <>
              <Button appearance="default" onClick={onVerify}>
                {verified ? 'Undo verification' : 'Verify alignment'}
              </Button>
              <Button appearance="default" onClick={onSnooze}>Snooze 7 days</Button>
            </>
          )}
        </Inline>
      </Stack>
    </Box>
  );
}

function KpiCard({ label, value, children }) {
  // Equal widths come from the flexbox base, not the content: a zero
  // width with flexGrow 1 makes every card start at 0 and grow by the
  // same share, and minWidth 0 lets a card shrink below its content
  // instead of the longest label setting the width. The row Inline
  // stretches the cards, so they are equal height too.
  return (
    <Box xcss={{ flexGrow: 1, width: '0px', minWidth: '0px' }} padding="space.200" backgroundColor="color.background.neutral">
      <Stack space="space.050">
        <Text>{label}</Text>
        <Text size="large">{value}</Text>
        {children}
      </Stack>
    </Box>
  );
}

function App() {
  const [extensionType, setExtensionType] = useState(null);
  const [issueKey, setIssueKey] = useState(null);
  const [projectKey, setProjectKey] = useState(null);
  const [cloudId, setCloudId] = useState(null);
  const [siteUrl, setSiteUrl] = useState(null);
  const [accountId, setAccountId] = useState(null);
  const [resolverOk, setResolverOk] = useState(true);

  useEffect(() => {
    invoke('getHealth', {}).then((health) => {
      if (!health || !health.ok) setResolverOk(false);
    }).catch(() => setResolverOk(false));
    view.getContext().then((ctx) => {
      if (!ctx) return;
      if (ctx.extension && ctx.extension.type) setExtensionType(ctx.extension.type);
      if (ctx.extension && ctx.extension.issue && ctx.extension.issue.key) setIssueKey(ctx.extension.issue.key);
      if (ctx.extension && ctx.extension.project && ctx.extension.project.key) setProjectKey(ctx.extension.project.key);
      if (ctx.cloudId) setCloudId(ctx.cloudId);
      if (ctx.siteUrl) setSiteUrl(ctx.siteUrl);
      if (ctx.accountId) setAccountId(ctx.accountId);
    }).catch(() => {});
  }, []);

  if (extensionType === 'jira:issuePanel') {
    return (
      <IssueTrace
        issueKey={issueKey}
        projectKey={projectKey}
        cloudId={cloudId}
        siteUrl={siteUrl}
        resolverOk={resolverOk}
      />
    );
  }
  return (
    <CommandCenter
      projectKey={projectKey}
      cloudId={cloudId}
      siteUrl={siteUrl}
      accountId={accountId}
      surface={extensionType}
      resolverOk={resolverOk}
      ready={extensionType !== null}
    />
  );
}

// Surface 1: the issue panel. One issue, one drift trace, on mount.
// Never a full project scan: the panel is a narrow column, and the
// person is already looking at this issue.
function IssueTrace({ issueKey, projectKey, cloudId, siteUrl, resolverOk }) {
  const [review, setReview] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [reviewed, setReviewed] = useState([]);
  const [snoozed, setSnoozed] = useState([]);
  const [ran, setRan] = useState(false);
  const [showSnoozed, setShowSnoozed] = useState(false);

  const runIssue = async () => {
    if (!issueKey) return;
    setLoading(true);
    setError(null);
    try {
      const payload = projectKey
        ? { issueKey, projectKey, cloudId: cloudId || undefined }
        : { issueKey };
      const result = await invoke('review-issue', payload);
      if (result && result.error) {
        setError(result.error);
        return;
      }
      setReview(result);
      setRan(true);
      if (projectKey) {
        try {
          const saved = await invoke('getReviewState', { projectKey });
          if (saved && !saved.error) {
            setReviewed((saved.reviewed || []).map((m) => (typeof m === 'string' ? m : m.id)));
            setSnoozed((saved.snoozed || []).map((m) => (typeof m === 'string' ? m : m.id)));
          }
        } catch (e) {
          // Session only marks when storage does not answer.
        }
      }
    } catch (e) {
      setError('The issue check failed. Try again.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (issueKey) runIssue();
    // Runs once when the issue on screen is known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issueKey]);

  const persist = async (nextReviewed, nextSnoozed) => {
    if (!projectKey) return;
    try {
      await invoke('setReviewState', { projectKey, reviewed: nextReviewed, snoozed: nextSnoozed });
    } catch (e) {
      // Session only marks when storage does not answer.
    }
  };

  const toggleVerified = (id) => {
    const next = reviewed.includes(id) ? reviewed.filter((n) => n !== id) : [...reviewed, id];
    setReviewed(next);
    persist(next, snoozed);
  };

  const snoozeFinding = (id) => {
    const next = [...snoozed, id];
    setSnoozed(next);
    persist(reviewed, next);
  };

  // Unsnooze one finding: it returns to the open list at once.
  const unsnoozeFinding = (id) => {
    const next = snoozed.filter((n) => n !== id);
    setSnoozed(next);
    persist(reviewed, next);
  };

  const openFindings = (review && review.openFindings ? review.openFindings : review ? review.findings : [])
    .filter((f) => !reviewed.includes(findingId(f)) && !snoozed.includes(findingId(f)));

  const snoozedFindings = (review && review.findings ? review.findings : [])
    .filter((f) => snoozed.includes(findingId(f)));

  // Coverage for this one issue: what was actually read. The panel
  // may only claim the issue matches its linked decisions and goals
  // when at least one decision or goal was actually checked. Zero
  // linked decisions and zero readable goals is Unlinked, never a
  // green match.
  const coverage = review && review.coverage ? review.coverage : null;
  const checkedSomething = !!coverage && (coverage.decisionsRead + coverage.goalsRead) > 0;
  const coverageLines = coverage ? [
    'Decisions: ' + coverage.decisionsRead + ' linked'
      + (coverage.decisionsUnavailable > 0 ? ', ' + coverage.decisionsUnavailable + ' unreadable' : ''),
    'Goals: ' + (coverage.goalsAttempted === false
      ? 'not checked'
      : coverage.goalsRead + ' linked'
        + (coverage.goalsUnavailable > 0 ? ', ' + coverage.goalsUnavailable + ' unreadable' : '')),
    'Evidence: ' + coverage.evidenceRead + ' linked',
  ] : [];

  return (
    <Box padding="space.200">
      <Stack space="space.150">
        {!resolverOk && <SectionMessage title="Waymark did not answer" appearance="warning"><Text>Try reloading the page. If it keeps failing, the app may need reinstalling.</Text></SectionMessage>}
        {error && <SectionMessage title="Check needed" appearance="warning"><Text>{error}</Text></SectionMessage>}
        {!issueKey && <Text>Open an issue to see its drift trace.</Text>}
        {loading && <Spinner size="medium" />}
        {loading && <Text>Checking this issue for drift.</Text>}
        {!loading && ran && review && openFindings.length === 0 && checkedSomething && (
          <SectionMessage title="No drift detected" appearance="success">
            <Text>This issue matches its linked decisions and goals.</Text>
          </SectionMessage>
        )}
        {!loading && ran && review && openFindings.length === 0 && !checkedSomething && (
          <SectionMessage title="Unlinked" appearance="information">
            <Text>No linked decisions or goals were checked for this issue, so there is nothing to match against. Link a decision or a goal to verify it.</Text>
          </SectionMessage>
        )}
        {!loading && ran && review && coverageLines.length > 0 && (
          <Stack space="space.050">
            {coverageLines.map((line) => <Text key={line}>{line}</Text>)}
          </Stack>
        )}
        {!loading && ran && review && openFindings.length > 0 && openFindings.map((f) => (
          <DriftTraceCard
            key={findingId(f)}
            finding={f}
            siteUrl={siteUrl}
            verified={reviewed.includes(findingId(f))}
            snoozed={false}
            onVerify={() => toggleVerified(findingId(f))}
            onSnooze={() => snoozeFinding(findingId(f))}
            onUnsnooze={() => unsnoozeFinding(findingId(f))}
          />
        ))}
        {!loading && ran && review && snoozedFindings.length > 0 && (
          <Stack space="space.100">
            <Text>{'Snoozed (' + snoozedFindings.length + ')'}</Text>
            <Button appearance="default" onClick={() => setShowSnoozed(!showSnoozed)}>
              {showSnoozed ? 'Hide snoozed' : 'Show snoozed'}
            </Button>
            {showSnoozed && snoozedFindings.map((f) => (
              <DriftTraceCard
                key={findingId(f)}
                finding={f}
                siteUrl={siteUrl}
                verified={reviewed.includes(findingId(f))}
                snoozed={true}
                onVerify={() => toggleVerified(findingId(f))}
                onSnooze={() => snoozeFinding(findingId(f))}
                onUnsnooze={() => unsnoozeFinding(findingId(f))}
              />
            ))}
          </Stack>
        )}
        {ran && (
          <Inline space="space.100" alignBlock="center">
            <Button appearance="default" onClick={runIssue}>{loading ? 'Checking...' : 'Check again'}</Button>
            {review && review.checkedAt && <Text>{'Last checked ' + lastCheckedText(review.checkedAt)}</Text>}
          </Inline>
        )}
      </Stack>
    </Box>
  );
}

// Surfaces 2 and 3: the project page and the global full page.
// One command center in a centered container: a project picker that
// never disappears, four equal health cards, one summary line, and a
// drift trace card per finding. Sample workspaces are a small link,
// never a primary tab. A project with no findings shows an all-clear
// state, and a filter that matches nothing says so with a reset.
function CommandCenter({ projectKey, cloudId, siteUrl, accountId, surface, resolverOk, ready }) {
  const [review, setReview] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [source, setSource] = useState('live');
  const [dataNotes, setDataNotes] = useState([]);
  const [severityFilter, setSeverityFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState('all');
  const [hideReviewed, setHideReviewed] = useState(false);
  const [keyMissing, setKeyMissing] = useState(false);
  const [reviewed, setReviewed] = useState([]);
  const [snoozed, setSnoozed] = useState([]);
  const [projects, setProjects] = useState([]);
  const [selectedKey, setSelectedKey] = useState('');
  const [projectsError, setProjectsError] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [restoring, setRestoring] = useState(true);
  const restoredRef = useRef(false);

  const loadStoredState = async (key) => {
    try {
      const saved = await invoke('getReviewState', { projectKey: key });
      if (saved && !saved.error) {
        setReviewed((saved.reviewed || []).map((m) => (typeof m === 'string' ? m : m.id)));
        setSnoozed((saved.snoozed || []).map((m) => (typeof m === 'string' ? m : m.id)));
        return;
      }
    } catch (e) {
      // Session only marks when storage does not answer.
    }
    setReviewed([]);
    setSnoozed([]);
  };

  const runReview = async (which, key) => {
    const cleanKey = String(key || '').trim().toUpperCase();
    setError(null);
    setKeyMissing(false);
    setSource(which);
    setLoading(true);
    try {
      let result;
      if (which === 'live') {
        if (!cleanKey) {
          setKeyMissing(true);
          setReview(null);
          return;
        }
        result = await invoke('getDriftReview', { projectKey: cleanKey, cloudId: cloudId || undefined });
      } else {
        result = await invoke('getDriftReview', { mode: which });
      }
      if (result && result.error) {
        setError(result.error);
        setReview(null);
        return;
      }
      setReview(result);
      setDataNotes(result.dataNotes || []);
      setSeverityFilter('all');
      setKindFilter('all');
      if (which === 'live') {
        await loadStoredState(cleanKey);
        // Remember the pick for this user, so the full page restores
        // it on reload instead of opening on an empty picker. Fire
        // and forget: storage must never block the review itself.
        if (accountId) {
          invoke('setLastProject', { accountId, projectKey: cleanKey }).catch(() => {});
        }
      } else {
        setReviewed([]);
        setSnoozed([]);
      }
    } catch (e) {
      setError('Review failed. Try again.');
      setReview(null);
    } finally {
      setLoading(false);
    }
  };

  // Load the project list once, then auto-run the context project on
  // the project page. The global page has no context project, so it
  // waits for the user to pick one.
  useEffect(() => {
    if (!ready) return;
    invoke('listProjects', {}).then((res) => {
      if (res && !res.error && Array.isArray(res.projects)) {
        setProjects(res.projects);
      } else {
        setProjectsError(true);
      }
    }).catch(() => setProjectsError(true));
    // Runs once when the surface is ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    if (ready && projectKey) {
      setSelectedKey(projectKey);
      runReview('live', projectKey);
    }
    // Auto-run once when the project page knows its project.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, projectKey]);

  // Restore the last project this user picked, full page only: the
  // project page already has a context project, and it wins. Runs
  // once, when the project list and the user are both known, and only
  // when the stored key is still a project this user can see.
  // restoring stays true until the restore has resolved, so the
  // picker shows a loading state instead of the empty "Select a
  // project" option on first reload. Every exit sets it false: the
  // project page and the already-picked cases need no restore, a
  // failed project list means the textfield fallback shows instead,
  // and the async read settles it in finally whether it finds a
  // stored key or not. The in-flight case returns without touching
  // it, so a re-render cannot flash the empty picker while the
  // stored read is still running.
  useEffect(() => {
    if (!ready || !accountId) return;
    if (projectKey || selectedKey) {
      setRestoring(false);
      return;
    }
    if (projectsError) {
      setRestoring(false);
      return;
    }
    if (restoredRef.current) return;
    if (projects.length === 0) return;
    restoredRef.current = true;
    invoke('getLastProject', { accountId }).then((saved) => {
      if (!saved || saved.error || !saved.projectKey) return;
      if (!projects.some((p) => p.key === saved.projectKey)) return;
      pickProject(saved.projectKey);
    }).catch(() => {}).finally(() => setRestoring(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, accountId, projects, projectKey, selectedKey, projectsError]);

  const persist = async (nextReviewed, nextSnoozed) => {
    if (source !== 'live' || !review || !review.projectKey) return;
    try {
      await invoke('setReviewState', { projectKey: review.projectKey, reviewed: nextReviewed, snoozed: nextSnoozed });
    } catch (e) {
      // Session only marks when storage does not answer.
    }
  };

  const toggleVerified = (id) => {
    const next = reviewed.includes(id) ? reviewed.filter((n) => n !== id) : [...reviewed, id];
    setReviewed(next);
    persist(next, snoozed);
  };

  const snoozeFinding = (id) => {
    const next = [...snoozed, id];
    setSnoozed(next);
    persist(reviewed, next);
  };

  const pickProject = (key) => {
    setSelectedKey(key);
    if (key) runReview('live', key);
  };

  const backToLive = () => {
    setSource('live');
    setReview(null);
    setError(null);
    if (selectedKey) runReview('live', selectedKey);
  };

  // Open findings, minus anything marked in this session. The health
  // score is recomputed from the open list, so it moves the moment a
  // finding is verified.
  const baseOpen = review && review.openFindings ? review.openFindings : [];
  const openNow = baseOpen.filter((f) => !reviewed.includes(findingId(f)) && !snoozed.includes(findingId(f)));
  const openHealth = Math.max(0, 100
    - 8 * openNow.filter((f) => f.severity === 'high').length
    - 4 * openNow.filter((f) => f.severity === 'medium').length
    - 2 * openNow.filter((f) => f.severity === 'low').length);
  const openHigh = openNow.filter((f) => f.severity === 'high').length;
  const openDrift = openNow.filter((f) => f.kind === 'decision-drift' || f.kind === 'goal-drift' || f.kind === 'goal-changed').length;
  const liveReadiness = openHealth >= 80 && openHigh === 0 ? 'Safe to ship' : openHealth >= 50 ? 'Needs review' : 'Blocked by drift';

  // Data notes are plumbing for Rovo, not user copy. The only note
  // that ever reaches the screen is the partial scan note, as one
  // plain sentence.
  const partialScanNote = dataNotes.find((note) => note.includes('were reviewed'));

  // The trace list shows every finding, verified ones included,
  // unless the Hide reviewed toggle hides them. Verified findings
  // used to vanish whatever the toggle said, so the page claimed
  // "No findings match" while the summary above counted findings.
  const allFindings = review && review.findings ? review.findings : [];
  const visibleFindings = allFindings
    .filter((f) => !snoozed.includes(findingId(f)))
    .filter((f) => severityFilter === 'all' || f.severity === severityFilter)
    .filter((f) => kindFilter === 'all' || f.kind === kindFilter)
    .filter((f) => !hideReviewed || !reviewed.includes(findingId(f)));
  const hiddenReviewedCount = hideReviewed
    ? allFindings.filter((f) => reviewed.includes(findingId(f)) && !snoozed.includes(findingId(f))
      && (severityFilter === 'all' || f.severity === severityFilter)
      && (kindFilter === 'all' || f.kind === kindFilter)).length
    : 0;

  const kindOptions = review && review.byKind ? Object.keys(review.byKind).sort() : [];
  const severityOptions = [
    { label: 'All severities', value: 'all' },
    { label: 'High', value: 'high' },
    { label: 'Medium', value: 'medium' },
    { label: 'Low', value: 'low' },
  ];
  const kindSelectOptions = [{ label: 'All drift types', value: 'all' }]
    .concat(kindOptions.map((kind) => ({ label: (kindLabels[kind] || kind) + ' (' + review.byKind[kind] + ')', value: kind })));
  const projectOptions = [{ label: 'Select a project', value: '' }]
    .concat(projects.map((p) => ({ label: p.name + ' (' + p.key + ')', value: p.key })));

  const resetFilters = () => {
    setSeverityFilter('all');
    setKindFilter('all');
    setHideReviewed(false);
  };

  const sourceLabel = source === 'live'
    ? 'Live review of project ' + (review ? review.projectKey : selectedKey) + '.'
    : source === 'clean' ? 'Sample clean workspace.' : 'Sample drift workspace.';

  // One string, not JSX expressions with spaces between them: the
  // Forge renderer drops the whitespace-only text nodes between
  // expressions, so the page text joined words ("findingsacross").
  // A single string keeps the spaces in the DOM text itself.
  const summaryText = review
    ? sourceLabel + ' ' + plural(review.findingCount, 'finding', 'findings')
      + ' across ' + plural(review.issueCount, 'issue', 'issues')
      + ', ' + plural(openNow.length, 'finding', 'findings') + ' still open. '
      + plural(review.cleanIssueCount, 'issue', 'issues') + ' with no findings.'
    : '';

  // The centered container is a three-column spacer row, not a
  // maxWidth. The host-side xcss validator drops marginInline auto,
  // margins take space tokens only, and maxWidth never constrained
  // the render in production. Round 3 used width min(1150px, 100%)
  // and the container still spanned the full width at 1398px, so the
  // min() function itself is the suspect: the validator drops the
  // whole xcss object when it holds a value it cannot apply, and the
  // installed validator contract lists width as allowCSS true, which
  // covers a plain px value. The KPI cards prove it live: their
  // width 0px passes and the cards are equal. So this round tries a
  // plain width 1150px on the middle box, with the spacer boxes
  // unchanged. The box can still shrink below 1150px on narrow
  // screens: flexShrink is 1 by default and minWidth is 0px. No
  // maxWidth, no marginInline anywhere here.
  // The heading renders only on the global full page: Jira already
  // supplies the Waymark title on the project page, so rendering
  // ours there stacks two large headings.
  return (
    <Inline grow="fill" space="space.0" alignBlock="stretch">
      <Box xcss={{ flexGrow: 1 }} />
      <Box xcss={{ width: '1150px', minWidth: '0px' }} padding="space.300">
      <Stack space="space.200">
        {surface === 'global:fullPage' && <Heading as="h1">Waymark</Heading>}
        <Text>Audit Jira work against Confluence decisions and Teamwork Graph goals before release.</Text>
        <Text>Grounded drift intelligence: deterministic evidence from Jira, Confluence, and the Teamwork Graph, with zero hallucination. Rovo turns the same facts into a release-readiness briefing.</Text>
        {!resolverOk && <SectionMessage title="Waymark did not answer" appearance="warning"><Text>Try reloading the page. If it keeps failing, the app may need reinstalling.</Text></SectionMessage>}
        {error && source === 'live' && <SectionMessage title="Check needed" appearance="warning"><Text>{error}</Text></SectionMessage>}

        <Inline space="space.100" alignBlock="center">
          {projectsError ? (
            <Stack space="space.100">
              <Text>Projects could not be listed, so type a project key.</Text>
              <Inline space="space.100" alignBlock="center">
                <Textfield value={keyInput} onChange={(e) => { setKeyInput(e.target.value); setKeyMissing(false); }} placeholder="For example KAN" />
                <Button appearance="primary" onClick={() => runReview('live', keyInput)}>{loading ? 'Running review...' : 'Run audit'}</Button>
              </Inline>
            </Stack>
          ) : restoring ? (
            <Inline space="space.100" alignBlock="center">
              <Spinner size="small" />
              <Text>Loading projects.</Text>
            </Inline>
          ) : (
            <Select
              options={projectOptions}
              value={projectOptions.find((o) => o.value === selectedKey)}
              onChange={(opt) => pickProject(opt ? opt.value : '')}
            />
          )}
          {!projectsError && (
            <Button appearance="primary" onClick={() => runReview('live', selectedKey)}>{loading ? 'Running review...' : 'Re-run audit'}</Button>
          )}
          {source === 'live' && (
            <Button appearance="subtle" onClick={() => runReview('demo')}>Load sample workspace</Button>
          )}
          {source !== 'live' && (
            <Button appearance="subtle" onClick={backToLive}>Back to live projects</Button>
          )}
        </Inline>
        {keyMissing && <Text>Pick a project first.</Text>}

        {source === 'live' && !selectedKey && !restoring && (
          <Text>Pick a project, then click Re-run audit.</Text>
        )}
        {source !== 'live' && (
          <Text>This is a sample workspace, no key needed.</Text>
        )}
        {source === 'demo' && (
          <Button appearance="subtle" onClick={() => runReview('clean')}>Try the clean example instead</Button>
        )}
        {source === 'clean' && (
          <Button appearance="subtle" onClick={() => runReview('demo')}>Try the drift demo instead</Button>
        )}

        {loading && <Spinner size="medium" />}
        {loading && <Text>Reviewing the project.</Text>}

        {review && !loading && (
          <Stack space="space.200">
            <Inline space="space.150" alignBlock="stretch">
              <KpiCard label="Project health" value={openHealth + ' / 100'}>
                <Lozenge appearance={readinessTone(liveReadiness)}>{liveReadiness}</Lozenge>
              </KpiCard>
              <KpiCard label="High risks" value={String(openHigh)} />
              <KpiCard label="Decision and goal drift" value={String(openDrift)} />
              <KpiCard label="Verified findings" value={String(reviewed.length)} />
            </Inline>
            <Text>{summaryText}</Text>
            {partialScanNote && <Text>{partialScanNote}</Text>}

            {review.findingCount === 0 && (
              <SectionMessage title={(review.projectKey || selectedKey) + ' is aligned'} appearance="success">
                <Text>{plural(review.issueCount, 'issue', 'issues') + ' checked, 0 drift detected.'}</Text>
              </SectionMessage>
            )}

            {review.findingCount > 0 && (
              <Stack space="space.150">
                <Inline space="space.150" alignBlock="center">
                  <Select
                    options={severityOptions}
                    value={severityOptions.find((o) => o.value === severityFilter)}
                    onChange={(opt) => setSeverityFilter(opt ? opt.value : 'all')}
                  />
                  <Select
                    options={kindSelectOptions}
                    value={kindSelectOptions.find((o) => o.value === kindFilter)}
                    onChange={(opt) => setKindFilter(opt ? opt.value : 'all')}
                  />
                  <Text>Hide reviewed</Text>
                  <Toggle label="Hide reviewed" isChecked={hideReviewed} onChange={(e) => setHideReviewed(e.target.checked)} />
                </Inline>
                {hiddenReviewedCount > 0 && (
                  <Text>{plural(hiddenReviewedCount, 'verified finding', 'verified findings') + ' hidden by the Hide reviewed toggle.'}</Text>
                )}
                {visibleFindings.length === 0 && (
                  <EmptyState
                    header="No findings match your filters"
                    description="Try clearing a filter, or run the review again."
                    primaryAction={<Button appearance="primary" onClick={resetFilters}>Reset filters</Button>}
                  />
                )}
                {visibleFindings.map((f) => (
                  <DriftTraceCard
                    key={findingId(f)}
                    finding={f}
                    siteUrl={siteUrl}
                    verified={reviewed.includes(findingId(f))}
                    onVerify={() => toggleVerified(findingId(f))}
                    onSnooze={() => snoozeFinding(findingId(f))}
                  />
                ))}
              </Stack>
            )}

            <Box padding="space.200" backgroundColor="color.background.neutral">
              <Stack space="space.100">
                <Text>Ask Rovo</Text>
                <Text>Check this project for drift. Which decisions changed after work started. What is the health of this project. Which work drifted from its goals. Is this project ready to ship.</Text>
                <Text>Ask these questions in Rovo chat. Rovo answers from the same evidence as this page, with the same citations. Open Rovo chat from Jira and ask one of these.</Text>
              </Stack>
            </Box>
          </Stack>
        )}
      </Stack>
      </Box>
      <Box xcss={{ flexGrow: 1 }} />
    </Inline>
  );
}

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
