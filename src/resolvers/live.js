// Waymark live data source.
// Reads real Jira issues, Confluence decision pages, and Teamwork Graph
// goal links, pull requests, and deployments, and shapes them into the
// plain project objects the core already checks. No @forge/api import
// in this file: the caller injects request functions, so this module
// runs in plain Node with mocked clients for tests, and in the Forge
// runtime with the real ones.
//
// Honesty rules, enforced here and nowhere else:
// - A read that fails returns unavailable, never invented data.
// - A goal link only exists when the graph returns it. A graph failure
//   emits a goal-unavailable link, so the core reports it, and a data
//   note names the reason. Nothing is guessed.
// - Goal status comes from the latest goal update, read through the
//   atlassianGoalUpdates curated query. The goal node itself carries
//   updatedAt and archived, so goal-changed works live.
// - Missing evidence is only cleared by a real Confluence page, pull
//   request, or deployment. A generic Jira "relates to" link does not
//   count. Pull requests and deployments are verified through the
//   Teamwork Graph, never trusted from issuelinks alone.
// - The JQL search caps at 50 issues. A bigger project is reviewed
//   partially and the review says so in dataNotes.
// - Per-issue enrichment runs with bounded concurrency, 8 at a time,
//   and skips calls that cannot change the result: remote links are
//   fetched for every issue, because the evidence check needs the
//   Confluence page even for done issues; goal calls are skipped for
//   done issues, and pull request and deployment calls run only for
//   in review or done issues. Page owners come from the curated
//   confluencePageOwners query when the graph answers, and the page
//   keeps its REST version author when it does not, so the evidence
//   always names who edited the decision and when.

const MAX_ISSUES = 50;
const GRAPH_PAGE_SIZE = 25;
const MAX_GRAPH_PAGES = 4;
const CONCURRENCY = 8;
const MAX_RETRIES = 3;

// Operation names need at least 3 characters before the underscore and
// at least 4 after it, or the graph answers HTTP 200 with a
// DataFetchingException. Verified against the Atlassian curated queries
// docs and the Codegeist tutorial that used these same queries.
const WORK_ITEM_GOALS_QUERY = `query waymark_workItemGoals($id: ID!, $first: Int, $after: String) {
  jiraWorkItemGoals(id: $id, first: $first, after: $after) {
    edges { node { ... on AtlassianGoal { id name url updatedAt archived } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const GOAL_UPDATES_QUERY = `query waymark_goalUpdates($goalId: ID!, $first: Int) {
  atlassianGoalUpdates(goalId: $goalId, first: $first) {
    edges { node { ... on AtlassianGoalUpdate { id newState createdAt newScore summary } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const WORK_ITEM_PRS_QUERY = `query waymark_workItemPullRequests($id: ID!, $first: Int) {
  jiraWorkItemLinkedExternalPullRequests(id: $id, first: $first) {
    edges { node { ... on ExternalPullRequest { id title displayName url status author { name } createdAt } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const WORK_ITEM_DEPLOYMENTS_QUERY = `query waymark_workItemDeployments($id: ID!, $first: Int) {
  jiraWorkItemLinkedExternalDeployments(id: $id, first: $first) {
    edges { node { ... on ExternalDeployment { id displayName url state environment { displayName type } createdAt } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

// Owners of one Confluence page, through the curated
// confluencePageOwners query. The id argument takes a page ARI.
// Needs read:graph:page:confluence and read:graph:user:atlassian.
const PAGE_OWNERS_QUERY = `query waymark_pageOwners($id: ID!, $first: Int) {
  confluencePageOwners(id: $id, first: $first) {
    edges { node { ... on AtlassianUser { id name } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

function workItemAri(cloudId, issueId) {
  return 'ari:cloud:jira:' + cloudId + ':issue/' + issueId;
}

function pageAri(cloudId, pageId) {
  return 'ari:cloud:confluence:' + cloudId + ':page/' + pageId;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Retry a call that returns a Forge style response. A call counts as
// good only when the HTTP status is ok. Transient failures (429 and
// 5xx) are retried with backoff from 200 ms, doubling, capped at
// 1.2 s, plus jitter. Anything else fails fast. Returns the response
// or null when every attempt failed.
async function withRetry(call, deps) {
  const doSleep = (deps && deps.sleep) || sleep;
  let last = null;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
    try {
      const res = await call();
      last = res;
      if (res && res.ok) return res;
      const status = res ? res.status : 0;
      if (status !== 429 && (status < 500 || status >= 600)) return res;
    } catch (err) {
      last = null;
      if (attempt === MAX_RETRIES - 1) return null;
    }
    if (attempt < MAX_RETRIES - 1) {
      await doSleep(Math.min(1200, 200 * 2 ** attempt) + Math.floor(Math.random() * 250));
    }
  }
  return last;
}

async function readJson(res) {
  if (!res) return null;
  try {
    return await res.json();
  } catch (err) {
    return null;
  }
}

// One Teamwork Graph call. Returns { ok, data, reason }. A call counts
// as good only when it has data and no errors: the API reports some
// failures with HTTP 200 and a DataFetchingException, so a check on
// res.ok alone would carry on with no data.
async function graphQuery(requestGraph, query, variables, operationName, deps) {
  if (typeof requestGraph !== 'function') {
    return { ok: false, data: null, reason: 'Teamwork Graph is not wired in this build' };
  }
  const res = await withRetry(() => requestGraph(query, variables, operationName), deps);
  if (!res || !res.ok) {
    return { ok: false, data: null, reason: 'Teamwork Graph call failed' + (res ? ' (HTTP ' + res.status + ')' : '') };
  }
  const body = await readJson(res);
  if (!body || !body.data || (body.errors && body.errors.length > 0)) {
    const first = body && body.errors && body.errors[0];
    return { ok: false, data: null, reason: 'Teamwork Graph returned an error' + (first && first.message ? ': ' + first.message : '') };
  }
  return { ok: true, data: body.data, reason: null };
}

function isDoneStatus(status) {
  const s = String(status || '').toLowerCase();
  return s === 'done' || s === 'closed' || s === 'resolved';
}

// Map one Jira search result row into the core issue shape. Full
// comment bodies are never requested: no check reads comments, so
// lastCommentAt stays null. statusCategory is captured when Jira
// returns it, so custom workflows do not silently fail the checks.
function mapJiraIssue(raw) {
  const fields = (raw && raw.fields) || {};
  const status = (fields.status && fields.status.name) || 'Unknown';
  const category = (fields.status && fields.status.statusCategory && fields.status.statusCategory.key) || null;
  return {
    key: raw.key,
    id: raw.id,
    summary: (fields.summary) || null,
    status,
    statusCategory: category,
    assigneeAccountId: (fields.assignee && fields.assignee.accountId) || null,
    createdAt: fields.created || null,
    updatedAt: fields.updated || null,
    dueDate: fields.duedate || null,
    lastCommentAt: null,
    // Jira has no on-track flag. Default true, so a linked at-risk goal
    // still fires goal drift. Never set false without evidence.
    onTrack: true,
    hasEvidence: false,
  };
}

// Map Jira issue links into blocked-by links. Only a real blocker
// counts: the standard Blocks link type ("is blocked by" inward), or
// any link type whose name mentions blocking. A generic "relates to"
// link never counts as a blocker, and never counts as evidence.
function mapBlockedByLinks(issuelinks) {
  const out = [];
  for (const entry of Array.isArray(issuelinks) ? issuelinks : []) {
    const type = (entry && entry.type) || {};
    const typeName = String(type.name || '').toLowerCase();
    const inward = String(type.inward || '').toLowerCase();
    const target = entry.inwardIssue || null;
    if (!target || !target.key) continue;
    if (inward !== 'is blocked by' && !typeName.includes('block')) continue;
    const targetStatus = (target.fields && target.fields.status && target.fields.status.name) || null;
    out.push({
      type: 'blocked-by',
      id: target.key,
      blockerKey: target.key,
      blockerStatus: targetStatus,
    });
  }
  return out;
}

// Pull the Confluence content id out of a page URL, or null when the
// URL is not a Confluence page link. Matches
// /wiki/spaces/<key>/pages/<id>/<slug>. TinyURLs (/wiki/x/<short>)
// cannot be read from the URL alone; they are returned as a tiny
// marker so the caller can try to resolve the redirect.
function extractConfluencePageId(url) {
  if (typeof url !== 'string') return null;
  const full = url.match(/\/wiki\/spaces\/[^/]+\/pages\/(\d+)(?:\/|$)/);
  if (full) return { kind: 'page', id: full[1] };
  const tiny = url.match(/\/wiki\/x\/([A-Za-z0-9_-]+)(?:\/|$|\?|#)/);
  if (tiny) return { kind: 'tiny', id: tiny[1] };
  return null;
}

// Fetch the goals linked to one work item through the curated
// jiraWorkItemGoals query, paging with the after cursor instead of
// stopping at 25 edges. Each distinct goal then gets its latest
// update, cached per review, so at-risk and off-track status is live
// instead of guessed. Returns { ok, goals, reason }. A goal has
// title, url, updatedAt, archived, and status when an update exists.
async function fetchIssueGoals(requestGraph, issueAri, deps, updateCache) {
  const goals = [];
  let after = null;
  for (let page = 0; page < MAX_GRAPH_PAGES; page += 1) {
    const result = await graphQuery(
      requestGraph, WORK_ITEM_GOALS_QUERY,
      { id: issueAri, first: GRAPH_PAGE_SIZE, after }, 'waymark_workItemGoals', deps,
    );
    if (!result.ok) return { ok: false, goals: [], reason: result.reason };
    const conn = result.data && result.data.jiraWorkItemGoals;
    if (!conn || !Array.isArray(conn.edges)) {
      return { ok: false, goals: [], reason: 'Teamwork Graph returned no goal connection' };
    }
    for (const edge of conn.edges) {
      const node = edge && edge.node;
      if (!node || !node.name) continue;
      goals.push({
        id: node.id || null,
        title: node.name,
        url: node.url || null,
        updatedAt: node.updatedAt || null,
        archived: node.archived === true,
        status: undefined,
      });
    }
    const pageInfo = conn.pageInfo || {};
    if (!pageInfo.hasNextPage || !pageInfo.endCursor) break;
    after = pageInfo.endCursor;
  }
  // Latest update per goal, so the status is live. Cached per review:
  // several issues often link the same goal.
  const cache = updateCache || new Map();
  for (const goal of goals) {
    if (!goal.id) continue;
    if (cache.has(goal.id)) {
      const cached = cache.get(goal.id);
      if (cached) goal.status = cached.status;
      continue;
    }
    const update = await fetchLatestGoalUpdate(requestGraph, goal.id, deps);
    cache.set(goal.id, update);
    if (update && update.status) goal.status = update.status;
  }
  return { ok: true, goals, reason: null };
}

const GOAL_STATE_MAP = {
  AT_RISK: 'at-risk',
  OFF_TRACK: 'off-track',
  ON_TRACK: 'on-track',
  DONE: 'done',
  ARCHIVED: 'archived',
  PAUSED: 'paused',
  PENDING: 'pending',
  CANCELLED: 'cancelled',
};

async function fetchLatestGoalUpdate(requestGraph, goalId, deps) {
  const result = await graphQuery(
    requestGraph, GOAL_UPDATES_QUERY,
    { goalId, first: 1 }, 'waymark_goalUpdates', deps,
  );
  if (!result.ok) return null;
  const conn = result.data && result.data.atlassianGoalUpdates;
  if (!conn || !Array.isArray(conn.edges) || conn.edges.length === 0) return null;
  const node = conn.edges[0].node;
  if (!node) return null;
  return {
    status: GOAL_STATE_MAP[String(node.newState || '').toUpperCase()] || null,
    updatedAt: node.createdAt || null,
    summary: node.summary || null,
    score: typeof node.newScore === 'number' ? node.newScore : null,
  };
}

// Pull requests linked to one work item, verified through the graph.
// Returns { ok, links, reason }. An empty list is a real answer, not
// a failure: the issue simply has no linked pull request.
async function fetchIssuePullRequests(requestGraph, issueAri, deps) {
  const result = await graphQuery(
    requestGraph, WORK_ITEM_PRS_QUERY,
    { id: issueAri, first: GRAPH_PAGE_SIZE }, 'waymark_workItemPullRequests', deps,
  );
  if (!result.ok) return { ok: false, links: [], reason: result.reason };
  const conn = result.data && result.data.jiraWorkItemLinkedExternalPullRequests;
  if (!conn || !Array.isArray(conn.edges)) return { ok: false, links: [], reason: 'Teamwork Graph returned no pull request connection' };
  const links = conn.edges.map((edge) => edge && edge.node).filter((n) => n && n.id).map((node) => ({
    type: 'pull-request',
    id: node.id,
    pr: {
      title: node.title || node.displayName || null,
      url: node.url || null,
      status: node.status || null,
      author: (node.author && node.author.name) || null,
    },
  }));
  return { ok: true, links, reason: null };
}

// Owners of one Confluence page, through the curated
// confluencePageOwners query. Returns { ok, owners, reason }.
// Defensive by design: the query is known to return a null user node
// on some sites (Atlassian developer community, Nov 2026), and the
// call needs read:graph:page:confluence and
// read:graph:user:atlassian scopes, so a null node, a missing scope,
// or any failure returns no owners and the page keeps the version
// author from the Confluence REST read instead. Owners never block
// the review, and a missing scope returns empty rows, not an error,
// so the fallback is silent.
async function fetchPageOwners(requestGraph, pageAriValue, deps) {
  const result = await graphQuery(
    requestGraph, PAGE_OWNERS_QUERY,
    { id: pageAriValue, first: GRAPH_PAGE_SIZE }, 'waymark_pageOwners', deps,
  );
  if (!result.ok) return { ok: false, owners: [], reason: result.reason };
  const conn = result.data && result.data.confluencePageOwners;
  if (!conn || !Array.isArray(conn.edges)) {
    return { ok: false, owners: [], reason: 'Teamwork Graph returned no page owner connection' };
  }
  const owners = conn.edges.map((edge) => edge && edge.node)
    .filter((n) => n && typeof n.name === 'string' && n.name.trim() !== '')
    .map((n) => n.name);
  return { ok: true, owners, reason: null };
}

// Deployments linked to one work item, verified through the graph.
async function fetchIssueDeployments(requestGraph, issueAri, deps) {
  const result = await graphQuery(
    requestGraph, WORK_ITEM_DEPLOYMENTS_QUERY,
    { id: issueAri, first: GRAPH_PAGE_SIZE }, 'waymark_workItemDeployments', deps,
  );
  if (!result.ok) return { ok: false, links: [], reason: result.reason };
  const conn = result.data && result.data.jiraWorkItemLinkedExternalDeployments;
  if (!conn || !Array.isArray(conn.edges)) return { ok: false, links: [], reason: 'Teamwork Graph returned no deployment connection' };
  const links = conn.edges.map((edge) => edge && edge.node).filter((n) => n && n.id).map((node) => ({
    type: 'deployment',
    id: node.id,
    deployment: {
      title: node.displayName || null,
      url: node.url || null,
      state: node.state || null,
      environment: (node.environment && node.environment.displayName) || null,
    },
  }));
  return { ok: true, links, reason: null };
}

// Run async work over items with bounded concurrency, keeping result
// order. A slow or failing item never blocks the rest.
async function mapPool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  }
  const workers = Array.from({ length: Math.min(size, items.length) }, worker);
  await Promise.all(workers);
  return out;
}

// Build a live source around injected request functions.
// deps: { requestJira, requestConfluence, requestGraph, cloudId,
//   maxIssues, sleep }.
function createLiveSource(deps) {
  const requestJira = deps.requestJira;
  const requestConfluence = deps.requestConfluence;
  const requestGraph = deps.requestGraph;
  const cloudId = deps.cloudId || null;
  const maxIssues = (deps.maxIssues && deps.maxIssues > 0) ? deps.maxIssues : MAX_ISSUES;
  const notes = [];
  let baseUrlCache = undefined;
  let tinyNoteAdded = false;

  async function jiraGet(path) {
    if (typeof requestJira !== 'function') return null;
    const res = await withRetry(() => requestJira(path), deps);
    if (!res || !res.ok) return null;
    return readJson(res);
  }

  async function confluenceGet(path) {
    if (typeof requestConfluence !== 'function') return null;
    const res = await withRetry(() => requestConfluence(path), deps);
    if (!res || !res.ok) return null;
    return readJson(res);
  }

  // The site base URL, for building Jira issue links. Read once per
  // review from serverInfo, cached. Null when it cannot be read.
  async function getBaseUrl() {
    if (baseUrlCache !== undefined) return baseUrlCache;
    const info = await jiraGet('/rest/api/3/serverInfo');
    baseUrlCache = (info && info.baseUrl) || null;
    return baseUrlCache;
  }

  // Resolve a Confluence TinyURL (/wiki/x/<short>) to a content id by
  // following the redirect. Best effort: when it cannot be resolved
  // the link is skipped and the review notes it once, never invented.
  async function resolveTinyUrl(shortId) {
    if (typeof requestConfluence !== 'function') return null;
    try {
      const res = await requestConfluence('/wiki/x/' + shortId, { redirect: 'manual' });
      const location = res && res.headers && typeof res.headers.get === 'function'
        ? res.headers.get('location') : null;
      if (typeof location === 'string') {
        const match = location.match(/\/pages\/(\d+)(?:\/|$)/);
        if (match) return match[1];
      }
    } catch (err) {
      // Fall through: unresolvable.
    }
    return null;
  }

  // Read the remote links of one issue and turn Confluence page links
  // into decision-page links. A page that cannot be read becomes
  // page 'unavailable', which the core reports as a finding. Any
  // remote link counts as evidence only when it is a real page, pull
  // request, or deployment: a bare URL never clears missing-evidence.
  async function linksForIssue(issueKey) {
    const body = await jiraGet('/rest/api/3/issue/' + issueKey + '/remotelink');
    if (body === null && typeof requestJira === 'function') {
      notes.push('Remote links could not be read for ' + issueKey + '; decision pages and evidence may be missed.');
    }
    const remote = Array.isArray(body) ? body : [];
    const links = [];
    for (const entry of remote) {
      const url = entry && entry.object && entry.object.url;
      const parsed = extractConfluencePageId(url);
      if (!parsed) continue;
      let pageId = parsed.id;
      if (parsed.kind === 'tiny') {
        pageId = await resolveTinyUrl(parsed.id);
        if (!pageId) {
          if (!tinyNoteAdded) {
            tinyNoteAdded = true;
            notes.push('Some Confluence short links (/wiki/x/...) could not be resolved to a page; those decisions are not checked.');
          }
          continue;
        }
      }
      const pageBody = await confluenceGet('/wiki/rest/api/content/' + pageId + '?expand=version');
      if (!pageBody || !pageBody.version) {
        links.push({ type: 'decision-page', id: 'page-' + pageId, page: 'unavailable' });
        continue;
      }
      const page = {
        title: pageBody.title || null,
        updatedAt: (pageBody.version && pageBody.version.when) || null,
        versionNumber: (pageBody.version && pageBody.version.number) || null,
        author: (pageBody.version && pageBody.version.by && pageBody.version.by.displayName) || null,
        url,
      };
      // Page owners from the Teamwork Graph, when it answers. A null
      // node, a missing scope, or a failed call leaves owners off,
      // and the version author above is the evidence instead.
      if (cloudId) {
        const owners = await fetchPageOwners(requestGraph, pageAri(cloudId, pageId), deps);
        if (owners.ok && owners.owners.length > 0) page.owners = owners.owners;
      }
      links.push({
        type: 'decision-page',
        id: 'page-' + pageId,
        page,
      });
    }
    return { links, hasRemoteLinks: remote.length > 0 };
  }

  // Read the goal links of one open issue through the graph. A graph
  // failure emits a goal-unavailable link, so the core reports it,
  // instead of silently dropping the goal. No site id means the graph
  // was never attempted: that stays a data note, not a finding per
  // issue, because nothing was actually tried.
  async function goalLinksForIssue(issue, updateCache) {
    if (!cloudId) {
      notes.push('Teamwork Graph was not read for ' + issue.key + ': no site id is available.');
      return [];
    }
    const result = await fetchIssueGoals(requestGraph, workItemAri(cloudId, issue.id), deps, updateCache);
    if (!result.ok) {
      return [{ type: 'goal', id: 'goal-unavailable-' + issue.key, goal: 'unavailable', goalUnavailableReason: result.reason }];
    }
    return result.goals.map((goal) => ({ type: 'goal', id: goal.id || ('goal-' + issue.key), goalId: goal.id || null, goal }));
  }

  // Pull request and deployment links for one issue, verified through
  // the graph. Only called for in review or done issues, the only
  // ones missing-evidence can fire on. A graph failure here is a data
  // note, not a finding: the issue keeps whatever other evidence it
  // has, and the review says the check could not run.
  async function evidenceLinksForIssue(issue) {
    const links = [];
    const ari = cloudId ? workItemAri(cloudId, issue.id) : null;
    if (!ari) return links;
    const [prs, deployments] = await Promise.all([
      fetchIssuePullRequests(requestGraph, ari, deps),
      fetchIssueDeployments(requestGraph, ari, deps),
    ]);
    if (prs.ok) links.push(...prs.links);
    else notes.push('Pull requests could not be verified for ' + issue.key + ': ' + prs.reason + '.');
    if (deployments.ok) links.push(...deployments.links);
    else notes.push('Deployments could not be verified for ' + issue.key + ': ' + deployments.reason + '.');
    return links;
  }

  // Enrich one issue: remote links, goals when open, pull requests
  // and deployments when in review or done. The calls for one issue
  // run concurrently; issues run in a bounded pool of 8.
  async function enrichIssue(issue, raw, updateCache) {
    const links = [];
    const done = isDoneStatus(issue.status);
    const inReview = String(issue.status || '').toLowerCase() === 'in review'
      || String(issue.status || '').toLowerCase().includes('review');
    const jobs = [];
    // Remote links run for every issue, including done ones. The
    // missing-evidence check needs the Confluence page link to clear
    // a done issue, and skipping this call made a linked page
    // invisible, so done work with a real decision page was flagged
    // as having no evidence. Goal links stay open-only: the goal
    // checks never fire on done work, so that call cannot change
    // the result for a done issue.
    jobs.push((async () => {
      const remote = await linksForIssue(issue.key);
      links.push(...remote.links);
    })());
    if (!done) {
      jobs.push((async () => {
        const goalLinks = await goalLinksForIssue(issue, updateCache);
        links.push(...goalLinks);
      })());
    }
    if (inReview || done) {
      jobs.push((async () => {
        const evidenceLinks = await evidenceLinksForIssue(issue);
        links.push(...evidenceLinks);
      })());
    }
    await Promise.all(jobs);
    const blockerLinks = mapBlockedByLinks(raw && raw.fields && raw.fields.issuelinks);
    links.push(...blockerLinks);
    issue.hasEvidence = links.some((l) => l.type === 'page'
      || l.type === 'decision-page' || l.type === 'pull-request' || l.type === 'deployment');
    return links;
  }

  async function loadProject(projectKey) {
    notes.length = 0;
    tinyNoteAdded = false;
    const search = await jiraGet(
      '/rest/api/3/search/jql?jql=' + encodeURIComponent('project=' + projectKey + ' ORDER BY updated DESC')
      + '&fields=status,assignee,created,updated,duedate,summary,issuelinks&maxResults=' + maxIssues,
    );
    if (!search || !Array.isArray(search.issues)) return null;
    // /search/jql returns no total. A nextPageToken means more issues
    // exist than the cap reviewed.
    if (search.nextPageToken) {
      notes.push('Project ' + projectKey + ' has more than ' + search.issues.length + ' issues; only the first ' + search.issues.length + ' were reviewed.');
    }
    const issues = search.issues.map(mapJiraIssue);
    const people = {};
    for (const raw of search.issues) {
      const assignee = raw.fields && raw.fields.assignee;
      if (assignee && assignee.accountId) {
        people[assignee.accountId] = { displayName: assignee.displayName || assignee.accountId, active: assignee.active !== false };
      }
    }
    const updateCache = new Map();
    const links = {};
    const enriched = await mapPool(issues, CONCURRENCY, async (issue) => {
      const raw = search.issues.find((r) => r.key === issue.key);
      return enrichIssue(issue, raw, updateCache);
    });
    issues.forEach((issue, i) => { links[issue.key] = enriched[i]; });
    const baseUrl = await getBaseUrl();
    return { key: projectKey, issues, links, people, dataNotes: notes.slice(), baseUrl, graphAttempted: !!cloudId };
  }

  async function loadIssue(issueKey) {
    notes.length = 0;
    tinyNoteAdded = false;
    const raw = await jiraGet(
      '/rest/api/3/issue/' + encodeURIComponent(issueKey)
      + '?fields=status,assignee,created,updated,duedate,summary,issuelinks,project',
    );
    if (!raw || !raw.key) return null;
    const issue = mapJiraIssue(raw);
    const projectKey = (raw.fields && raw.fields.project && raw.fields.project.key) || null;
    const updateCache = new Map();
    const links = await enrichIssue(issue, raw, updateCache);
    const people = {};
    const assignee = raw.fields && raw.fields.assignee;
    if (assignee && assignee.accountId) {
      people[assignee.accountId] = { displayName: assignee.displayName || assignee.accountId, active: assignee.active !== false };
    }
    const baseUrl = await getBaseUrl();
    const project = { key: projectKey, issues: [issue], links: { [issue.key]: links }, people, dataNotes: notes.slice(), baseUrl, graphAttempted: !!cloudId };
    return { project, issue, links };
  }

  return { loadProject, loadIssue, graph: null, notes, getBaseUrl };
}

module.exports = {
  createLiveSource,
  fetchIssueGoals,
  fetchLatestGoalUpdate,
  fetchIssuePullRequests,
  fetchIssueDeployments,
  fetchPageOwners,
  mapJiraIssue,
  mapBlockedByLinks,
  extractConfluencePageId,
  workItemAri,
  pageAri,
  WORK_ITEM_GOALS_QUERY,
  WORK_ITEM_PRS_QUERY,
  WORK_ITEM_DEPLOYMENTS_QUERY,
  GOAL_UPDATES_QUERY,
  PAGE_OWNERS_QUERY,
  MAX_ISSUES,
  CONCURRENCY,
};
