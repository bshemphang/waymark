// Waymark Custom UI, full page and project page.
// Same backend, same resolvers, same 8 drift checks as the UI Kit
// frontend: this file only changes how the page looks, never what it
// says. The issue panel stays UI Kit in src/frontend/index.jsx.
// Pure wording and date helpers live in format.js and are unit tested;
// this file renders them. The concept is a release readiness briefing:
// verdict first, then the evidence. The signature moment is the Drift
// Trace card: the Jira issue, the drift, and the Confluence decision
// or Teamwork Graph goal it drifted from, side by side, with the exact
// dates that prove the drift.
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke, view } from '@forge/bridge';
import {
  findingId, shortDate, plural, evidenceText,
  kindLabels, readinessTone, liveReadiness, openHealthScore,
  reviewSummary,
  matchesFinding, historyDate, trendLabel, auditMarkdown,
  SAMPLE_DEMO_VALUE, SAMPLE_CLEAN_VALUE, isSampleValue, livePickerProjects,
} from './format.js';
import './styles.css';

const ROVO_QUESTIONS = [
  'Check this project for drift.',
  'Which decisions changed after work started?',
  'What is the health of this project?',
  'Which work drifted from its goals?',
  'Is this project ready to ship?',
];

const SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };
const SEVERITY_PILL = { high: 'danger', medium: 'warning', low: 'info' };

// The centered container as an inline style, not only a stylesheet
// rule. The stylesheet carries the same constraint, but the live
// Forge iframe has now ignored the stylesheet rule, the body rule,
// and an inline !important on body across three deploys, while the
// JS bundle in the same check was current. An inline style on the
// element itself lives in the JS bundle, so it cannot be stale
// separately from the JS, and no stylesheet can beat it without an
// !important width rule, of which there are none. The width is
// literal, never a custom property. The build also versions the CSS
// filename per release, so a stale cached bundle.css can never be
// served for a new version. A fourth mechanism, an imperative
// setProperty with !important in the CommandCenter effect, plus an
// explicit box-sizing on .wm and body in the stylesheet, covers a
// wrapper rule overriding max-width, margin, or box-sizing.
const CONTAINER_STYLE = { width: '1150px', maxWidth: '100%', marginLeft: 'auto', marginRight: 'auto' };

// One unified hero strip: verdict word, score, and coverage counts
// together, so the first screen proves the audit ran instead of
// repeating the same number in a verdict bar and a KPI card. When
// anything is snoozed the strip shows both scores, raw and open,
// with the snoozed count, so a snooze can never silently lift the
// verdict. The mark follows the word, never color alone.
function Hero({ readiness, health, rawHealth, snoozedCount, summary }) {
  const tone = readinessTone(readiness);
  const mark = readiness === 'Safe to ship' ? '✓' : readiness === 'Blocked by drift' ? '✕' : '!';
  return (
    <div className={'wm-hero wm-hero--' + tone} role="status">
      <span className="wm-hero-mark" aria-hidden="true">{mark}</span>
      <div className="wm-hero-main">
        <span className="wm-hero-word">{readiness}</span>
        <span className="wm-hero-score">{health + ' / 100 '}<span>project health</span></span>
        {snoozedCount > 0 && (
          <span className="wm-hero-raw">Raw {rawHealth} / Open {health} · {snoozedCount} snoozed</span>
        )}
      </div>
      <p className="wm-hero-coverage">{summary}</p>
    </div>
  );
}

function KpiCard({ label, value, children }) {
  return (
    <div className="wm-kpi">
      <div className="wm-kpi-label">{label}</div>
      <div className="wm-kpi-value">{value}</div>
      {children}
    </div>
  );
}

// One artifact in the drift trace: a small label, the linked object,
// and its date. Labels keep the chain readable when a link is missing.
function Artifact({ label, title, detail, href }) {
  return (
    <div className="wm-artifact">
      <div className="wm-artifact-label">{label}</div>
      <div className="wm-artifact-title">
        {href ? <a href={href} target="_blank" rel="noreferrer">{title}</a> : title}
      </div>
      {detail && <div className="wm-artifact-detail">{detail}</div>}
    </div>
  );
}

function Arrow() {
  return <div className="wm-arrow" aria-hidden="true">→</div>;
}

// The signature moment: the three connected Atlassian artifacts side
// by side, issue, then drift, then the decision or goal it drifted
// from. A flat table row cannot show this; the chain is the finding.
function ArtifactChain({ finding, siteUrl }) {
  const e = finding.evidence || {};
  const issueUrl = finding.issueUrl || (siteUrl ? siteUrl + '/browse/' + finding.issueKey : null);
  const issueDetail = e.issueUpdated ? 'Updated ' + (shortDate(e.issueUpdated) || 'recently') : null;
  let other = null;
  if (finding.kind === 'decision-drift') {
    const detail = 'Edited ' + (shortDate(e.pageUpdated) || 'recently')
      + (e.pageAuthor ? ' by ' + e.pageAuthor : '')
      + (e.pageVersion ? ', version ' + e.pageVersion : '');
    other = (
      <Artifact
        label="Confluence decision"
        title={e.pageTitle || 'Decision page'}
        detail={detail}
        href={e.pageUrl || null}
      />
    );
  } else if (finding.kind === 'decision-unavailable') {
    other = <Artifact label="Confluence decision" title="Linked decision page" detail="Cannot be read" />;
  } else if (finding.kind === 'goal-drift' || finding.kind === 'goal-changed') {
    const detail = (finding.kind === 'goal-drift' ? (e.goalStatus || 'at risk') + ', ' : '')
      + 'Updated ' + (shortDate(e.goalUpdatedAt) || 'recently');
    other = (
      <Artifact
        label="Teamwork Graph goal"
        title={e.goalTitle || 'Goal'}
        detail={detail}
        href={e.goalUrl || null}
      />
    );
  } else if (finding.kind === 'goal-unavailable') {
    other = <Artifact label="Teamwork Graph goal" title="Linked goal" detail="Cannot be read" />;
  } else if (finding.kind === 'blocked-no-link') {
    other = <Artifact label="Blocker" title="Nothing linked" detail="No blocker linked" />;
  } else if (finding.kind === 'blocker-done') {
    const blockerUrl = e.blockerKey && siteUrl ? siteUrl + '/browse/' + e.blockerKey : null;
    other = (
      <Artifact
        label="Blocker"
        title={e.blockerKey || 'Blocker'}
        detail={e.blockerStatus || 'Done'}
        href={blockerUrl}
      />
    );
  } else if (finding.kind === 'missing-evidence') {
    other = <Artifact label="Evidence" title="No page, pull request, or deployment" detail={e.status || ''} />;
  }
  return (
    <div className="wm-trace-chain">
      <Artifact label="Jira issue" title={finding.issueKey} detail={issueDetail} href={issueUrl} />
      <Arrow />
      <Artifact label="Drift" title={kindLabels[finding.kind] || finding.kind} />
      {other && <Arrow />}
      {other}
    </div>
  );
}

// One finding as a drift trace card: severity, kind, issue link,
// the artifact chain, one plain sentence, the next step, and the
// actions. Verify alignment marks the finding reviewed, which moves
// the health score; snooze hides it for 7 days. A snoozed finding
// shows Unsnooze instead, so a snooze is always reversible.
function DriftTraceCard({ finding, siteUrl, verified, snoozed, onVerify, onSnooze, onUnsnooze }) {
  const pill = SEVERITY_PILL[finding.severity] || 'neutral';
  return (
    <article className={'wm-trace' + (verified ? ' wm-trace--verified' : '')}>
      <div className="wm-trace-head">
        <span className={'wm-pill wm-pill--' + pill}>{SEVERITY_LABEL[finding.severity] || finding.severity}</span>
        <span className="wm-trace-kind">{kindLabels[finding.kind] || finding.kind}</span>
        <span className="wm-trace-key">{finding.issueKey}</span>
        {verified && <span className="wm-verified-mark">✓ Verified</span>}
        {snoozed && <span className="wm-verified-mark">Snoozed</span>}
      </div>
      <h3 className="wm-trace-title">{finding.title}</h3>
      <ArtifactChain finding={finding} siteUrl={siteUrl} />
      <p className="wm-trace-evidence">{evidenceText(finding)}</p>
      <p className="wm-trace-next"><strong>Next step:</strong> {finding.nextStep}</p>
      <div className="wm-trace-actions">
        {snoozed ? (
          <button type="button" className="wm-btn" onClick={onUnsnooze}>Unsnooze</button>
        ) : (
          <>
            <button type="button" className="wm-btn" onClick={onVerify}>
              {verified ? 'Undo verification' : 'Verify alignment'}
            </button>
            <button type="button" className="wm-btn" onClick={onSnooze}>Snooze 7 days</button>
          </>
        )}
      </div>
    </article>
  );
}

function App() {
  const [extensionType, setExtensionType] = useState(null);
  const [projectKey, setProjectKey] = useState(null);
  const [cloudId, setCloudId] = useState(null);
  const [siteUrl, setSiteUrl] = useState(null);
  const [accountId, setAccountId] = useState(null);
  const [resolverOk, setResolverOk] = useState(true);
  const [colorMode, setColorMode] = useState(null);
  const [themePreference, setThemePreference] = useState('auto');

  useEffect(() => {
    invoke('getHealth', {}).then((health) => {
      if (!health || !health.ok) setResolverOk(false);
    }).catch(() => setResolverOk(false));
    // Opt into Jira theming, then read the site theme from the view
    // context. colorMode is light, dark, or auto; auto follows the
    // operating system, so it resolves through matchMedia below.
    view.theme.enable().catch(() => {});
    view.getContext().then((ctx) => {
      if (!ctx) return;
      if (ctx.extension && ctx.extension.type) setExtensionType(ctx.extension.type);
      if (ctx.extension && ctx.extension.project && ctx.extension.project.key) setProjectKey(ctx.extension.project.key);
      if (ctx.cloudId) setCloudId(ctx.cloudId);
      if (ctx.siteUrl) setSiteUrl(ctx.siteUrl);
      if (ctx.accountId) setAccountId(ctx.accountId);
      if (ctx.theme && typeof ctx.theme.colorMode === 'string') setColorMode(ctx.theme.colorMode);
    }).catch(() => {});
    // Container fallback, third mechanism after the .wm rule and the
    // body rule in styles.css. The literal width rule is proven
    // correct in a real browser, standalone and inside an iframe,
    // yet the live Forge iframe still renders full width, so the
    // stylesheet rule is not taking effect there. An inline style
    // with !important cannot be beaten by a stylesheet. The body
    // background follows the theme through the html rule in
    // styles.css, so the margins outside a narrowed body keep the
    // themed paper color.
    document.body.style.setProperty('max-width', '1150px', 'important');
    document.body.style.setProperty('margin-left', 'auto', 'important');
    document.body.style.setProperty('margin-right', 'auto', 'important');
  }, []);

  // The stored theme preference for this user. A manual choice wins
  // over Jira until the user picks Follow Jira again.
  useEffect(() => {
    if (!accountId) return;
    invoke('getThemePreference', { accountId }).then((saved) => {
      if (saved && !saved.error && (saved.theme === 'light' || saved.theme === 'dark' || saved.theme === 'auto')) {
        setThemePreference(saved.theme);
      }
    }).catch(() => {});
  }, [accountId]);

  const changeTheme = (value) => {
    setThemePreference(value);
    if (accountId) {
      invoke('setThemePreference', { accountId, theme: value }).catch(() => {});
    }
  };

  // Resolve the effective theme. A manual choice wins. Follow Jira
  // falls back to the view context, then the operating system.
  // Before the context arrives the OS setting decides, so a dark
  // site never flashes light first.
  useEffect(() => {
    const resolveMode = () => {
      if (themePreference === 'dark') return 'dark';
      if (themePreference === 'light') return 'light';
      if (colorMode === 'dark') return 'dark';
      if (colorMode === 'light') return 'light';
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    };
    document.documentElement.dataset.theme = resolveMode();
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => { document.documentElement.dataset.theme = resolveMode(); };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [colorMode, themePreference]);

  if (extensionType === null) {
    return (
      <div className="wm" style={CONTAINER_STYLE}>
        <div className="wm-loading"><span className="wm-spinner" aria-hidden="true" /><span>Loading Waymark.</span></div>
      </div>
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
      themePreference={themePreference}
      onThemeChange={changeTheme}
    />
  );
}

// The project page and the global full page. One command center in a
// centered container: a project picker that never disappears, the
// verdict first, four equal health cards, one summary line, and a
// drift trace card per finding. Sample workspaces are a small link,
// never a primary tab. A project with no findings shows an all-clear
// state, and a filter that matches nothing says so with a reset.
function CommandCenter({ projectKey, cloudId, siteUrl, accountId, surface, resolverOk, ready, themePreference, onThemeChange }) {
  const [review, setReview] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [source, setSource] = useState('live');
  const [dataNotes, setDataNotes] = useState([]);
  const [severityFilter, setSeverityFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [hideReviewed, setHideReviewed] = useState(false);
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [history, setHistory] = useState([]);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [reportNote, setReportNote] = useState(null);
  const [keyMissing, setKeyMissing] = useState(false);
  const [reviewed, setReviewed] = useState([]);
  const [snoozed, setSnoozed] = useState([]);
  const [projects, setProjects] = useState([]);
  const [selectedKey, setSelectedKey] = useState('');
  const [projectsError, setProjectsError] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [restoring, setRestoring] = useState(true);
  const restoredRef = useRef(false);
  const containerRef = useRef(null);
  // The last live project this user picked. Back to live projects
  // returns to it, because the picker may be showing a sample when
  // the button is clicked. Samples never land here.
  const lastLiveKeyRef = useRef('');

  // Fourth container mechanism: an inline !important width on the
  // element itself, set imperatively. A stylesheet rule can be beaten
  // by a wrapper rule with !important, but an inline !important
  // cannot. The stylesheet rule, the body rule, and the React inline
  // style are the first three mechanisms. box-sizing is set
  // explicitly too: the * rule has zero specificity, so any wrapper
  // rule that resets it to content-box would widen the padded
  // container by the padding, 48px.
  useEffect(() => {
    const el = containerRef.current;
    if (el) {
      el.style.setProperty('width', '1150px', 'important');
      el.style.setProperty('max-width', '100%', 'important');
      el.style.setProperty('margin-left', 'auto', 'important');
      el.style.setProperty('margin-right', 'auto', 'important');
      el.style.setProperty('box-sizing', 'border-box', 'important');
    }
    document.body.style.setProperty('box-sizing', 'border-box', 'important');
  }, []);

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

  const loadHistory = async (key) => {
    try {
      const res = await invoke('getAuditHistory', { projectKey: key });
      if (res && !res.error && Array.isArray(res.runs)) setHistory(res.runs);
    } catch (e) {
      // History is a bonus view, never blocks the review.
    }
  };

  // Wipe the stored audit history for the project on screen, after
  // a confirm click. Runs recorded before the dedupe existed can
  // hold identical rows; the read already collapses them, and this
  // clears the stored list for good.
  const clearHistory = async () => {
    if (!review || !review.projectKey) return;
    try {
      await invoke('clearAuditHistory', { projectKey: review.projectKey });
      setHistory([]);
    } catch (e) {
      // The list stays when storage does not answer.
    }
    setClearingHistory(false);
  };

  // opts.record decides whether this run is filed in the audit
  // history. User-initiated runs (picking a project, Re-run audit,
  // Back to live projects) record. The automatic runs on page load
  // and remount do not: every load re-running the same audit used to
  // append an identical history row, so the list grew by one on
  // every reload with nothing to tell the rows apart. The backend
  // dedupes identical consecutive runs as a second guard.
  const runReview = async (which, key, opts) => {
    const record = !opts || opts.record !== false;
    const cleanKey = String(key || '').trim().toUpperCase();
    setError(null);
    setKeyMissing(false);
    setReportNote(null);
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
      setSearchQuery('');
      // Record the run for the audit history, then refresh the list.
      // Fire and forget: storage must never block the review itself.
      // Sample runs are filed under the fixture key WAY, live runs
      // under the project key. A load that only re-runs the same
      // audit does not record: it only reloads the list.
      const historyKey = which === 'live' ? cleanKey : (result.projectKey || 'WAY');
      if (record) {
        invoke('recordAuditRun', {
          projectKey: historyKey,
          health: result.openHealthScore,
          openFindings: (result.openFindings || []).length,
        }).then(() => loadHistory(historyKey)).catch(() => loadHistory(historyKey));
      } else {
        loadHistory(historyKey);
      }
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
        // One sample dataset only: Jira's built-in example project
        // never appears as a picker option. The sample lives in the
        // picker as its own option instead, running the fixture.
        setProjects(livePickerProjects(res.projects));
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
      lastLiveKeyRef.current = projectKey;
      runReview('live', projectKey, { record: false });
    }
    // Auto-run once when the project page knows its project. A page
    // load is not a new audit, so it does not record a history row.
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
      pickProject(saved.projectKey, { record: false });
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

  // Unsnooze one finding: it returns to the open list and the health
  // score at once, because the open list is recomputed from the marks.
  const unsnoozeFinding = (id) => {
    const next = snoozed.filter((n) => n !== id);
    setSnoozed(next);
    persist(reviewed, next);
  };

  const unsnoozeAll = () => {
    setSnoozed([]);
    persist(reviewed, []);
  };

  // Mark every open finding reviewed at once. Snoozed findings stay
  // snoozed: they are out of the open list already, and unsnoozing
  // them is a separate, deliberate step.
  const markAllReviewed = () => {
    const ids = openNow.map((f) => findingId(f)).filter((id) => !reviewed.includes(id));
    if (ids.length === 0) return;
    const next = [...reviewed, ...ids];
    setReviewed(next);
    persist(next, snoozed);
  };

  // Export the current audit as Markdown, ready to paste into
  // Confluence or a release note. Client-side only: the text is
  // built here and downloaded as a file, no backend call, no scope.
  // The object URL is revoked after a delay, never at once: revoking
  // immediately after the click can cancel the download before the
  // browser has read the blob, and inside the Forge iframe a failed
  // download used to fail silently. The click always leaves a
  // visible confirmation naming the file, so silence itself is now
  // a visible failure, not an unknown outcome.
  const downloadReport = () => {
    if (!review) return;
    const filename = 'waymark-audit-' + (review.projectKey || 'project') + '.md';
    const md = auditMarkdown(
      { ...review, openFindings: openNow, openHealthScore: openHealth },
      review.projectKey || selectedKey || 'Project',
      source,
    );
    try {
      const blob = new Blob([md], { type: 'text/markdown' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setReportNote('Report downloaded as ' + filename + '.');
    } catch (e) {
      setReportNote('Download did not start. Use Copy report instead.');
    }
  };

  // Copy the same Markdown report to the clipboard, for when a
  // download is blocked inside the iframe. The Clipboard API first,
  // the textarea plus execCommand fallback second, because the API
  // needs a permission the iframe may not grant.
  const copyReport = async () => {
    if (!review) return;
    const md = auditMarkdown(
      { ...review, openFindings: openNow, openHealthScore: openHealth },
      review.projectKey || selectedKey || 'Project',
      source,
    );
    try {
      await navigator.clipboard.writeText(md);
      setReportNote('Report copied to the clipboard.');
      return;
    } catch (e) {
      // Fall through to the textarea method.
    }
    try {
      const area = document.createElement('textarea');
      area.value = md;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      setReportNote(ok ? 'Report copied to the clipboard.' : 'Copy did not work in this browser. Download the report instead.');
    } catch (e) {
      setReportNote('Copy did not work in this browser. Download the report instead.');
    }
  };

  // Picking a project runs it at once. The two sample values are not
  // project keys: they run the backend fixtures instead of a live
  // review, and the picker shows the sample as the selection, never
  // the live project it replaces. opts passes through to runReview:
  // the restore path picks with record false, a user pick records.
  const pickProject = (key, opts) => {
    setSelectedKey(key);
    if (key === SAMPLE_DEMO_VALUE) { runReview('demo', undefined, opts); return; }
    if (key === SAMPLE_CLEAN_VALUE) { runReview('clean', undefined, opts); return; }
    if (key) {
      lastLiveKeyRef.current = key;
      runReview('live', key, opts);
    }
  };

  // Re-run whatever is showing: the live project, or the sample.
  const rerun = () => {
    if (source === 'demo') { runReview('demo'); return; }
    if (source === 'clean') { runReview('clean'); return; }
    runReview('live', selectedKey);
  };

  const backToLive = () => {
    setSource('live');
    setReview(null);
    setError(null);
    const key = lastLiveKeyRef.current;
    if (key) {
      setSelectedKey(key);
      runReview('live', key);
    } else {
      setSelectedKey('');
    }
  };

  // Open findings, minus anything marked in this session. The health
  // score is recomputed from the open list, so it moves the moment a
  // finding is verified.
  const baseOpen = review && review.openFindings ? review.openFindings : [];
  const openNow = baseOpen.filter((f) => !reviewed.includes(findingId(f)) && !snoozed.includes(findingId(f)));
  const openHealth = openHealthScore(openNow);
  const openHigh = openNow.filter((f) => f.severity === 'high').length;
  const openDrift = openNow.filter((f) => f.kind === 'decision-drift' || f.kind === 'goal-drift' || f.kind === 'goal-changed').length;

  // The trace list shows every finding, verified ones included,
  // unless the Hide reviewed toggle hides them. Snoozed findings
  // live in their own section below, never in this list, and the
  // search box filters by key, summary, or decision or goal title.
  const allFindings = review && review.findings ? review.findings : [];
  const snoozedHigh = allFindings.filter((f) => snoozed.includes(findingId(f)) && f.severity === 'high').length;
  // The verdict takes the coverage and the snooze state with it:
  // incomplete coverage is Partial check, never Safe to ship, and a
  // snoozed high-risk finding is Safe except N snoozed, amber,
  // never pure green.
  const readiness = liveReadiness(openHealth, openNow, review ? review.coverage : null, {
    count: snoozed.length,
    high: snoozedHigh,
  });
  const summary = review ? reviewSummary(review, openNow.length) : '';

  // Data notes are plumbing for Rovo, not user copy. The only note
  // that ever reaches the screen is the partial scan note, as one
  // plain sentence.
  const partialScanNote = dataNotes.find((note) => note.includes('were reviewed'));

  const visibleFindings = allFindings
    .filter((f) => !snoozed.includes(findingId(f)))
    .filter((f) => severityFilter === 'all' || f.severity === severityFilter)
    .filter((f) => kindFilter === 'all' || f.kind === kindFilter)
    .filter((f) => matchesFinding(f, searchQuery))
    .filter((f) => !hideReviewed || !reviewed.includes(findingId(f)));
  const snoozedFindings = allFindings.filter((f) => snoozed.includes(findingId(f)));
  const trend = trendLabel(history);
  const hiddenReviewedCount = hideReviewed
    ? allFindings.filter((f) => reviewed.includes(findingId(f)) && !snoozed.includes(findingId(f))
      && (severityFilter === 'all' || f.severity === severityFilter)
      && (kindFilter === 'all' || f.kind === kindFilter)).length
    : 0;

  const kindOptions = review && review.byKind ? Object.keys(review.byKind).sort() : [];
  const isFullPage = surface === 'global:fullPage';
  const isProjectPage = surface === 'jira:projectPage';

  return (
    <div className="wm" style={CONTAINER_STYLE} ref={containerRef}>
      <header className="wm-head">
        <div className="wm-head-row">
          <p className="wm-eyebrow">Waymark · Release readiness</p>
          <label className="wm-theme" htmlFor="wm-theme-select">
            Theme
            <select
              id="wm-theme-select"
              className="wm-select"
              aria-label="Theme"
              value={themePreference}
              onChange={(e) => onThemeChange(e.target.value)}
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="auto">Follow Jira</option>
            </select>
          </label>
        </div>
        {isFullPage && <h1 className="wm-title">Is this project ready to ship?</h1>}
        {isFullPage && (
          <p className="wm-tagline">
            Waymark audits Jira work against Confluence decisions and Teamwork Graph goals,
            and turns the evidence into a ship or no-ship verdict.
          </p>
        )}
      </header>

      {!resolverOk && (
        <div className="wm-banner wm-banner--error" role="alert">
          <h2>Waymark did not answer</h2>
          <p>Try reloading the page. If it keeps failing, the app may need reinstalling.</p>
        </div>
      )}
      {error && source === 'live' && (
        <div className="wm-banner" role="alert">
          <h2>Check needed</h2>
          <p>{error}</p>
        </div>
      )}

      {/* Toolbar: one row on the full page, audit controls only on
          the project page. The project page is already inside its
          project, so it has no picker and no sample switcher: it
          locks to the context project. The theme lives in the header
          row now, opposite the eyebrow, so it never wraps the toolbar
          onto a second row. */}
      <div className="wm-toolbar">
        {isFullPage && (projectsError ? (
          <>
            <label className="wm-loading" htmlFor="wm-key-input">Projects could not be listed, so type a project key.</label>
            <input
              id="wm-key-input"
              className="wm-input"
              value={keyInput}
              onChange={(e) => { setKeyInput(e.target.value); setKeyMissing(false); }}
              placeholder="For example KAN"
            />
            <button type="button" className="wm-btn wm-btn-primary" onClick={() => runReview('live', keyInput)} disabled={loading}>
              {loading ? 'Running review…' : 'Run audit'}
            </button>
          </>
        ) : restoring ? (
          <div className="wm-loading"><span className="wm-spinner" aria-hidden="true" /><span>Loading projects.</span></div>
        ) : (
          <select
            className="wm-select"
            aria-label="Project"
            value={selectedKey}
            onChange={(e) => pickProject(e.target.value)}
          >
            <option value="">Select a project</option>
            <option value={SAMPLE_DEMO_VALUE}>Sample drift workspace</option>
            <option value={SAMPLE_CLEAN_VALUE}>Sample clean workspace</option>
            {projects.map((p) => (
              <option key={p.key} value={p.key}>{p.name + ' (' + p.key + ')'}</option>
            ))}
            {selectedKey && !isSampleValue(selectedKey) && !projects.some((p) => p.key === selectedKey) && (
              <option value={selectedKey}>{selectedKey}</option>
            )}
          </select>
        ))}
        {!projectsError && (
          <button type="button" className="wm-btn wm-btn-primary" onClick={rerun} disabled={loading || (source === 'live' && !selectedKey)}>
            {loading ? 'Running review…' : 'Re-run audit'}
          </button>
        )}
        {isFullPage && source === 'live' && (
          <button type="button" className="wm-btn wm-btn-subtle" onClick={() => pickProject(SAMPLE_DEMO_VALUE)}>Load sample workspace</button>
        )}
        {isFullPage && source !== 'live' && (
          <button type="button" className="wm-btn wm-btn-subtle" onClick={backToLive}>Back to live projects</button>
        )}
        {review && !loading && (
          <>
            <button type="button" className="wm-btn" onClick={downloadReport}>Download report</button>
            <button type="button" className="wm-btn" onClick={copyReport}>Copy report</button>
          </>
        )}
      </div>
      {keyMissing && <p className="wm-hint">Pick a project first.</p>}
      {isFullPage && source === 'live' && !selectedKey && !restoring && (
        <p className="wm-hint">Pick a project, then click Re-run audit.</p>
      )}
      {isFullPage && source !== 'live' && (
        <p className="wm-hint">
          This is a sample workspace, no key needed.
          {source === 'demo' && <button type="button" className="wm-btn wm-btn-subtle" onClick={() => pickProject(SAMPLE_CLEAN_VALUE)}>Try the clean example instead</button>}
          {source === 'clean' && <button type="button" className="wm-btn wm-btn-subtle" onClick={() => pickProject(SAMPLE_DEMO_VALUE)}>Try the drift demo instead</button>}
        </p>
      )}
      {reportNote && <p className="wm-report-note" role="status">{reportNote}</p>}

      {loading && (
        <div className="wm-loading" style={{ marginBottom: 24 }}>
          <span className="wm-spinner wm-spinner--large" aria-hidden="true" /><span>Reviewing the project.</span>
        </div>
      )}

      {review && !loading && (
        <>
          <Hero
            readiness={readiness}
            health={openHealth}
            rawHealth={review.healthScore}
            snoozedCount={snoozed.length}
            summary={summary}
          />
          <div className="wm-kpis">
            <KpiCard label="High risks" value={String(openHigh)} />
            <KpiCard label="Decision and goal drift" value={String(openDrift)} />
            <KpiCard label="Reviewed" value={reviewed.length + ' / ' + review.findingCount} />
          </div>
          {partialScanNote && <p className="wm-note">{partialScanNote}</p>}

          {review.findingCount === 0 && (
            <div className={'wm-clear' + (readiness === 'Partial check' ? ' wm-clear--partial' : '')} role="status">
              <span className="wm-clear-mark" aria-hidden="true">{readiness === 'Partial check' ? '!' : '✓'}</span>
              <div>
                <h2>{readiness === 'Partial check' ? 'Partial check' : (review.projectKey || selectedKey) + ' is aligned'}</h2>
                <p>{summary}</p>
              </div>
            </div>
          )}

          {review.findingCount > 0 && (
            <>
              <div className="wm-filters">
                <input
                  type="search"
                  className="wm-input wm-search"
                  aria-label="Search findings"
                  placeholder="Search by key, summary, or title"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <select
                  className="wm-select"
                  aria-label="Severity"
                  value={severityFilter}
                  onChange={(e) => setSeverityFilter(e.target.value)}
                >
                  <option value="all">All severities</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
                <select
                  className="wm-select"
                  aria-label="Drift type"
                  value={kindFilter}
                  onChange={(e) => setKindFilter(e.target.value)}
                >
                  <option value="all">All drift types</option>
                  {kindOptions.map((kind) => (
                    <option key={kind} value={kind}>{(kindLabels[kind] || kind) + ' (' + review.byKind[kind] + ')'}</option>
                  ))}
                </select>
                <button type="button" className="wm-btn" onClick={markAllReviewed} disabled={openNow.length === 0}>
                  Mark all reviewed
                </button>
                {snoozed.length > 0 && (
                  <button type="button" className="wm-btn" onClick={unsnoozeAll}>Unsnooze all</button>
                )}
                <label className="wm-toggle" htmlFor="wm-hide-reviewed">
                  <input
                    id="wm-hide-reviewed"
                    type="checkbox"
                    checked={hideReviewed}
                    onChange={(e) => setHideReviewed(e.target.checked)}
                  />
                  Hide reviewed
                </label>
              </div>
              {hiddenReviewedCount > 0 && (
                <p className="wm-hidden-note">{plural(hiddenReviewedCount, 'verified finding', 'verified findings') + ' hidden by the Hide reviewed toggle.'}</p>
              )}
              <div className="wm-findings">
                {visibleFindings.length === 0 && (
                  <div className="wm-empty">
                    <h2>No findings match your filters</h2>
                    <p>Try clearing a filter, or run the review again.</p>
                    <button
                      type="button"
                      className="wm-btn wm-btn-primary"
                      onClick={() => { setSeverityFilter('all'); setKindFilter('all'); setSearchQuery(''); setHideReviewed(false); }}
                    >
                      Reset filters
                    </button>
                  </div>
                )}
                {visibleFindings.map((f) => (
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
              </div>
            </>
          )}

          {review.findingCount > 0 && snoozedFindings.length > 0 && (
            <section className="wm-snoozed" aria-label="Snoozed findings">
              <div className="wm-snoozed-head">
                <h2>{'Snoozed (' + snoozedFindings.length + ')'}</h2>
                <button type="button" className="wm-btn wm-btn-subtle" onClick={() => setShowSnoozed(!showSnoozed)}>
                  {showSnoozed ? 'Hide snoozed' : 'Show snoozed'}
                </button>
                <button type="button" className="wm-btn" onClick={unsnoozeAll}>Unsnooze all</button>
              </div>
              <p className="wm-snoozed-note">Snoozed findings stay out of the health score for 7 days, then come back on their own. Unsnooze brings one back now.</p>
              {showSnoozed && (
                <div className="wm-findings">
                  {snoozedFindings.map((f) => (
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
                </div>
              )}
            </section>
          )}

          {history.length > 0 && (
            <section className="wm-history" aria-label="Audit history">
              <div className="wm-history-head">
                <h2>Audit history</h2>
                {clearingHistory ? (
                  <>
                    <button type="button" className="wm-btn" onClick={clearHistory}>Confirm clear</button>
                    <button type="button" className="wm-btn wm-btn-subtle" onClick={() => setClearingHistory(false)}>Cancel</button>
                  </>
                ) : (
                  <button type="button" className="wm-btn wm-btn-subtle" onClick={() => setClearingHistory(true)}>Clear history</button>
                )}
              </div>
              {trend && <p className="wm-history-trend">{trend}</p>}
              <ul>
                {[...history].slice(-5).reverse().map((run) => (
                  <li key={run.at}>
                    {historyDate(run.at) + '  ·  ' + run.health + ' / 100  ·  ' + plural(run.openFindings, 'open finding', 'open findings')}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="wm-rovo" aria-label="Ask Rovo">
            <h2>Ask Rovo</h2>
            <ul>
              {ROVO_QUESTIONS.map((q) => <li key={q}>{q}</li>)}
            </ul>
            <p>Ask these questions in Rovo chat. Rovo answers from the same evidence as this page, with the same citations. Open Rovo chat from Jira and ask one of these.</p>
          </section>
        </>
      )}

      <footer className="wm-footer">
        Grounded drift intelligence: deterministic evidence from Jira, Confluence, and the Teamwork Graph, with zero hallucination.
      </footer>
    </div>
  );
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode><App /></React.StrictMode>
);
