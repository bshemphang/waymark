// Tests for the Waymark live data source. Run with:
// node --test src/core/live.test.mjs
// No network, no Atlassian account, no Forge runtime needed. Every
// Forge API call is a mocked function returning a Forge style
// response: { ok, status, json }.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const live = require('../resolvers/live.js');
const drift = require('../core/drift.js');
const {
  createLiveSource, fetchIssueGoals, fetchLatestGoalUpdate,
  fetchIssuePullRequests, fetchIssueDeployments, fetchPageOwners,
  mapJiraIssue, mapBlockedByLinks, extractConfluencePageId, workItemAri, pageAri,
} = live;

const noSleep = () => Promise.resolve();

function okResponse(body, status) {
  return { ok: true, status: status || 200, json: async () => body };
}

function failResponse(status) {
  return { ok: false, status: status || 500, json: async () => ({}) };
}

function searchRow(overrides) {
  return {
    id: '10001',
    key: 'KAN-1',
    fields: {
      status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
      summary: 'Do checkout work',
      assignee: { accountId: 'user-active', displayName: 'Asha', active: true },
      created: '2026-11-20T09:00:00.000Z',
      updated: '2026-11-28T09:00:00.000Z',
      duedate: '2026-12-15T09:00:00.000Z',
      issuelinks: [],
      project: { key: 'KAN' },
      ...overrides,
    },
  };
}

function graphOk(goals) {
  return okResponse({
    data: {
      jiraWorkItemGoals: {
        edges: goals.map((g) => ({ node: {
          id: g.id || 'goal-1', name: g.title, url: g.url || null,
          updatedAt: g.updatedAt || null, archived: g.archived === true,
        } })),
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    },
  });
}

function graphForQuery(query) {
  if (query.includes('atlassianGoalUpdates')) {
    return okResponse({
      data: {
        atlassianGoalUpdates: {
          edges: [{ node: { id: 'u1', newState: 'ON_TRACK', createdAt: '2026-11-28T09:00:00.000Z', newScore: 70, summary: 'On track' } }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    });
  }
  if (query.includes('jiraWorkItemLinkedExternalPullRequests')) {
    return okResponse({
      data: {
        jiraWorkItemLinkedExternalPullRequests: {
          edges: [],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    });
  }
  if (query.includes('confluencePageOwners')) {
    return okResponse({
      data: {
        confluencePageOwners: {
          edges: [
            { node: { id: 'u1', name: 'Maya' } },
            { node: null },
            { node: { id: 'u2', name: 'Asha' } },
          ],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    });
  }
  if (query.includes('jiraWorkItemLinkedExternalDeployments')) {
    return okResponse({
      data: {
        jiraWorkItemLinkedExternalDeployments: {
          edges: [],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    });
  }
  return graphOk([{ id: 'g1', title: 'Ship checkout', url: 'https://example.test/goal', updatedAt: '2026-11-28T09:00:00.000Z', archived: false }]);
}

test('workItemAri builds the issue ARI from cloud id and numeric id', () => {
  assert.equal(workItemAri('cloud-123', '10001'), 'ari:cloud:jira:cloud-123:issue/10001');
});

test('extractConfluencePageId reads the id from a page URL and null otherwise', () => {
  const full = extractConfluencePageId('https://waymaker-app.atlassian.net/wiki/spaces/SD/pages/1234567/Decision');
  assert.equal(full.kind, 'page');
  assert.equal(full.id, '1234567');
  assert.equal(extractConfluencePageId('https://example.test/pr/9'), null);
  assert.equal(extractConfluencePageId(null), null);
});

test('extractConfluencePageId marks TinyURLs for redirect resolution', () => {
  const tiny = extractConfluencePageId('https://waymaker-app.atlassian.net/wiki/x/AbCdEf');
  assert.equal(tiny.kind, 'tiny');
  assert.equal(tiny.id, 'AbCdEf');
});

test('mapBlockedByLinks maps only real blocker links, never relates links', () => {
  const links = mapBlockedByLinks([
    { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'KAN-9', fields: { status: { name: 'Done' } } } },
    { type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, inwardIssue: { key: 'KAN-8', fields: { status: { name: 'In Progress' } } } },
    { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: 'KAN-7', fields: { status: { name: 'To Do' } } } },
  ]);
  assert.equal(links.length, 1);
  assert.equal(links[0].type, 'blocked-by');
  assert.equal(links[0].blockerKey, 'KAN-9');
  assert.equal(links[0].blockerStatus, 'Done');
});

test('mapJiraIssue shapes a search row for the core, without comment bodies', () => {
  const issue = mapJiraIssue(searchRow({}));
  assert.equal(issue.key, 'KAN-1');
  assert.equal(issue.status, 'In Progress');
  assert.equal(issue.statusCategory, 'indeterminate');
  assert.equal(issue.summary, 'Do checkout work');
  assert.equal(issue.assigneeAccountId, 'user-active');
  assert.equal(issue.lastCommentAt, null);
  assert.equal(issue.dueDate, '2026-12-15T09:00:00.000Z');
  assert.equal(issue.onTrack, true);
  assert.equal(issue.hasEvidence, false);
});

test('mapJiraIssue copes with a missing assignee', () => {
  const issue = mapJiraIssue(searchRow({ assignee: null }));
  assert.equal(issue.assigneeAccountId, null);
  assert.equal(issue.lastCommentAt, null);
});

test('fetchIssueGoals returns goal titles, updatedAt, and live status from the latest update', async () => {
  const requestGraph = async (query) => graphForQuery(query);
  const result = await fetchIssueGoals(requestGraph, 'ari:cloud:jira:c:issue/10001', { sleep: noSleep });
  assert.equal(result.ok, true);
  assert.equal(result.goals.length, 1);
  assert.equal(result.goals[0].title, 'Ship checkout');
  assert.equal(result.goals[0].updatedAt, '2026-11-28T09:00:00.000Z');
  assert.equal(result.goals[0].archived, false);
  assert.equal(result.goals[0].status, 'on-track');
});

test('fetchIssueGoals pages with the after cursor instead of stopping at 25', async () => {
  const requestGraph = async (query, variables) => {
    if (!variables.after) {
      return okResponse({
        data: {
          jiraWorkItemGoals: {
            edges: [{ node: { id: 'g1', name: 'Goal one', url: null, updatedAt: null, archived: false } }],
            pageInfo: { hasNextPage: true, endCursor: 'c1' },
          },
        },
      });
    }
    assert.equal(variables.after, 'c1');
    return okResponse({
      data: {
        jiraWorkItemGoals: {
          edges: [{ node: { id: 'g2', name: 'Goal two', url: null, updatedAt: null, archived: false } }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    });
  };
  const result = await fetchIssueGoals(requestGraph, 'ari:cloud:jira:c:issue/10001', { sleep: noSleep });
  assert.equal(result.ok, true);
  assert.equal(result.goals.length, 2);
  assert.equal(result.goals[1].title, 'Goal two');
});

test('fetchIssueGoals treats a DataFetchingException as a failure, not data', async () => {
  const requestGraph = async () => okResponse({ data: null, errors: [{ message: 'DataFetchingException' }] });
  const result = await fetchIssueGoals(requestGraph, 'ari:cloud:jira:c:issue/10001', { sleep: noSleep });
  assert.equal(result.ok, false);
  assert.match(result.reason, /DataFetchingException/);
});

test('fetchIssueGoals retries a 429 and then succeeds', async () => {
  let calls = 0;
  const requestGraph = async (query) => {
    if (query.includes('atlassianGoalUpdates')) return graphForQuery(query);
    calls += 1;
    if (calls < 3) return failResponse(429);
    return graphOk([{ title: 'Ship checkout' }]);
  };
  const result = await fetchIssueGoals(requestGraph, 'ari:cloud:jira:c:issue/10001', { sleep: noSleep });
  assert.equal(result.ok, true);
  assert.equal(calls, 3);
  assert.equal(result.goals.length, 1);
});

test('fetchIssueGoals gives up after retries and reports the failure', async () => {
  let calls = 0;
  const requestGraph = async (query) => {
    if (query.includes('atlassianGoalUpdates')) return graphForQuery(query);
    calls += 1;
    return failResponse(429);
  };
  const result = await fetchIssueGoals(requestGraph, 'ari:cloud:jira:c:issue/10001', { sleep: noSleep });
  assert.equal(result.ok, false);
  assert.equal(calls, 3);
});

test('fetchLatestGoalUpdate maps the goal state enum to the core status', async () => {
  const requestGraph = async () => okResponse({
    data: {
      atlassianGoalUpdates: {
        edges: [{ node: { id: 'u9', newState: 'OFF_TRACK', createdAt: '2026-11-27T09:00:00.000Z', newScore: 30, summary: 'Slipping' } }],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    },
  });
  const update = await fetchLatestGoalUpdate(requestGraph, 'goal-3', { sleep: noSleep });
  assert.equal(update.status, 'off-track');
  assert.equal(update.score, 30);
  const none = await fetchLatestGoalUpdate(async () => okResponse({
    data: { atlassianGoalUpdates: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } },
  }), 'goal-9', { sleep: noSleep });
  assert.equal(none, null);
});

test('fetchIssuePullRequests and fetchIssueDeployments return verified links', async () => {
  const requestGraph = async (query) => {
    if (query.includes('jiraWorkItemLinkedExternalPullRequests')) {
      return okResponse({
        data: {
          jiraWorkItemLinkedExternalPullRequests: {
            edges: [{ node: { id: 'pr-1', title: 'Fix checkout', displayName: 'Fix checkout', url: 'https://example.test/pr-1', status: 'MERGED', author: { name: 'Asha' }, createdAt: '2026-11-28T09:00:00.000Z' } }],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    }
    return okResponse({
      data: {
        jiraWorkItemLinkedExternalDeployments: {
          edges: [{ node: { id: 'dep-1', displayName: 'Prod deploy 42', url: 'https://example.test/dep-1', state: 'SUCCESSFUL', environment: { displayName: 'Production', type: 'PRODUCTION' }, createdAt: '2026-11-28T09:00:00.000Z' } }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    });
  };
  const prs = await fetchIssuePullRequests(requestGraph, 'ari:cloud:jira:c:issue/10001', { sleep: noSleep });
  assert.equal(prs.ok, true);
  assert.equal(prs.links.length, 1);
  assert.equal(prs.links[0].type, 'pull-request');
  assert.equal(prs.links[0].pr.title, 'Fix checkout');
  const deps = await fetchIssueDeployments(requestGraph, 'ari:cloud:jira:c:issue/10001', { sleep: noSleep });
  assert.equal(deps.ok, true);
  assert.equal(deps.links.length, 1);
  assert.equal(deps.links[0].type, 'deployment');
  assert.equal(deps.links[0].deployment.state, 'SUCCESSFUL');
});

function mockClients(overrides) {
  const open = searchRow({});
  const done = searchRow({
    status: { name: 'Done', statusCategory: { key: 'done' } },
    assignee: { accountId: 'user-left', displayName: 'Ravi', active: false },
  });
  done.id = '10002';
  done.key = 'KAN-2';
  const searchBody = {
    issues: [open, done],
    nextPageToken: 'tok-1',
  };
  const requestJira = async (path) => {
    if (path.includes('/remotelink')) {
      if (path.includes('KAN-1')) {
        return okResponse([{ id: '1', object: { url: 'https://waymaker-app.atlassian.net/wiki/spaces/SD/pages/1234567/Decision', title: 'Checkout decision' } }]);
      }
      return okResponse([]);
    }
    if (path.includes('/search/jql')) return okResponse(searchBody);
    if (path.includes('/issue/KAN-1?fields')) return okResponse(open);
    if (path.includes('/issue/KAN-9')) return failResponse(404);
    if (path.includes('/serverInfo')) return okResponse({ baseUrl: 'https://waymaker-app.atlassian.net' });
    return failResponse(404);
  };
  const requestConfluence = async (path) => {
    if (path.includes('/content/1234567')) {
      return okResponse({ title: 'Checkout decision', version: { when: '2026-11-29T09:00:00.000Z', number: 7, by: { displayName: 'Maya' } } });
    }
    return failResponse(404);
  };
  const requestGraph = async (query, variables) => graphForQuery(query);
  return {
    requestJira: (overrides && overrides.requestJira) || requestJira,
    requestConfluence: (overrides && overrides.requestConfluence) || requestConfluence,
    requestGraph: (overrides && overrides.requestGraph) || requestGraph,
    cloudId: 'cloud-123',
    sleep: noSleep,
  };
}

test('fetchPageOwners returns owner names and drops null user nodes', async () => {
  const requestGraph = async (query) => graphForQuery(query);
  const result = await fetchPageOwners(requestGraph, pageAri('cloud-123', '1234567'), { sleep: noSleep });
  assert.equal(result.ok, true);
  assert.deepEqual(result.owners, ['Maya', 'Asha']);
});

test('fetchPageOwners returns no owners when the graph fails, never throws', async () => {
  const failed = await fetchPageOwners(async () => failResponse(500), pageAri('cloud-123', '1234567'), { sleep: noSleep });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.owners, []);
  const exception = await fetchPageOwners(async () => okResponse({ data: null, errors: [{ message: 'DataFetchingException' }] }), pageAri('cloud-123', '1234567'), { sleep: noSleep });
  assert.equal(exception.ok, false);
  assert.deepEqual(exception.owners, []);
  const noGraph = await fetchPageOwners(null, pageAri('cloud-123', '1234567'), { sleep: noSleep });
  assert.equal(noGraph.ok, false);
  assert.deepEqual(noGraph.owners, []);
});

test('pageAri builds the Confluence page ARI from cloud id and content id', () => {
  assert.equal(pageAri('cloud-123', '1234567'), 'ari:cloud:confluence:cloud-123:page/1234567');
});

test('loadProject reads real shaped data: links, people, evidence, goals', async () => {
  const source = createLiveSource(mockClients({}));
  const project = await source.loadProject('KAN');
  assert.equal(project.key, 'KAN');
  assert.equal(project.issues.length, 2);
  assert.equal(project.people['user-active'].displayName, 'Asha');
  assert.equal(project.people['user-left'].active, false);
  const links1 = project.links['KAN-1'];
  const decisionPage = links1.find((l) => l.type === 'decision-page');
  assert.equal(links1.filter((l) => l.type === 'decision-page').length, 1);
  assert.equal(decisionPage.page.title, 'Checkout decision');
  assert.equal(decisionPage.page.updatedAt, '2026-11-29T09:00:00.000Z');
  assert.equal(decisionPage.page.author, 'Maya');
  assert.deepEqual(decisionPage.page.owners, ['Maya', 'Asha']);
  assert.equal(links1.filter((l) => l.type === 'goal').length, 1);
  assert.equal(links1.find((l) => l.type === 'goal').goal.title, 'Ship checkout');
  assert.equal(links1.find((l) => l.type === 'goal').goal.status, 'on-track');
  assert.equal(project.issues[0].hasEvidence, true);
  assert.equal(project.issues[1].hasEvidence, false);
  assert.equal(project.links['KAN-2'].length, 0);
  assert.equal(project.baseUrl, 'https://waymaker-app.atlassian.net');
});

test('loadProject fetches remote links for done issues so a linked decision page clears missing-evidence', async () => {
  const base = mockClients({});
  const requestJira = async (path) => {
    if (path.includes('/remotelink') && path.includes('KAN-2')) {
      return okResponse([{ id: '2', object: { url: 'https://waymaker-app.atlassian.net/wiki/spaces/SD/pages/1234567/Decision', title: 'Checkout decision' } }]);
    }
    return base.requestJira(path);
  };
  const source = createLiveSource({ ...base, requestJira });
  const project = await source.loadProject('KAN');
  const links2 = project.links['KAN-2'];
  assert.equal(links2.filter((l) => l.type === 'decision-page').length, 1);
  assert.equal(links2[0].page.title, 'Checkout decision');
  assert.equal(project.issues[1].hasEvidence, true);
  const result = drift.checkProject(project, '2026-12-03T00:00:00.000Z', {});
  assert.equal(result.findings.filter((f) => f.issueKey === 'KAN-2' && f.kind === 'missing-evidence').length, 0);
});

test('loadProject returns null when the search fails', async () => {
  const source = createLiveSource(mockClients({ requestJira: async () => failResponse(500) }));
  const project = await source.loadProject('KAN');
  assert.equal(project, null);
});

test('loadProject still loads when the graph fails, and emits goal-unavailable', async () => {
  const source = createLiveSource(mockClients({ requestGraph: async () => failResponse(500) }));
  const project = await source.loadProject('KAN');
  assert.equal(project.issues.length, 2);
  const goalLinks = project.links['KAN-1'].filter((l) => l.type === 'goal');
  assert.equal(goalLinks.length, 1);
  assert.equal(goalLinks[0].goal, 'unavailable');
  assert.match(goalLinks[0].goalUnavailableReason, /Teamwork Graph/);
});

test('loadProject marks an unreadable decision page as unavailable', async () => {
  const source = createLiveSource(mockClients({ requestConfluence: async () => failResponse(404) }));
  const project = await source.loadProject('KAN');
  const page = project.links['KAN-1'].find((l) => l.type === 'decision-page');
  assert.equal(page.page, 'unavailable');
});

test('loadProject notes a nextPageToken instead of trusting a total', async () => {
  const source = createLiveSource(mockClients({}));
  const project = await source.loadProject('KAN');
  assert.ok(project.dataNotes.some((n) => n.includes('more than 2 issues')));
  const noToken = createLiveSource(mockClients({
    requestJira: async (path) => {
      if (path.includes('/search/jql')) return okResponse({ issues: [searchRow({})] });
      if (path.includes('/remotelink')) return okResponse([]);
      if (path.includes('/serverInfo')) return okResponse({ baseUrl: 'https://waymaker-app.atlassian.net' });
      return failResponse(404);
    },
    requestGraph: async (query) => graphForQuery(query),
  }));
  const single = await noToken.loadProject('KAN');
  assert.equal(single.dataNotes.some((n) => n.includes('more than')), false);
});

test('loadIssue reads one issue and returns null on 404', async () => {
  const source = createLiveSource(mockClients({}));
  const found = await source.loadIssue('KAN-1');
  assert.equal(found.issue.key, 'KAN-1');
  assert.equal(found.project.key, 'KAN');
  assert.equal(found.links.filter((l) => l.type === 'goal').length, 1);
  const missing = await source.loadIssue('KAN-9');
  assert.equal(missing, null);
});

test('loadProject reports whether the Teamwork Graph was attempted at all', async () => {
  const attempted = await createLiveSource(mockClients({})).loadProject('KAN');
  assert.equal(attempted.graphAttempted, true);
  const never = await createLiveSource({ ...mockClients({}), cloudId: null }).loadProject('KAN');
  assert.equal(never.graphAttempted, false);
  // With no site id the goals were never attempted, so the coverage
  // says so instead of claiming zero goals exist.
  const result = drift.checkProject(never, '2026-12-03T00:00:00.000Z', {});
  assert.equal(result.coverage.goalsAttempted, false);
  assert.equal(result.coverage.goalsRead, 0);
  const single = await createLiveSource({ ...mockClients({}), cloudId: null }).loadIssue('KAN-1');
  assert.equal(single.project.graphAttempted, false);
});
