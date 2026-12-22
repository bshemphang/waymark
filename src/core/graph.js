// Waymark Teamwork Graph client interface.
// Pure JavaScript, no Forge imports, no network in this file.
// The caller supplies a fetcher, an async function that takes a goal id
// and returns a goal object shaped like { title, status, updatedAt }.
// In the local build no fetcher is supplied, so every graph call returns
// unavailable cleanly. In the live Forge app the resolver passes a
// fetcher that calls the curated jiraWorkItemGoals query through
// api.asUser().requestTeamworkGraph(). A fetcher that throws, times out,
// or returns nothing is treated as unavailable, never as an error that
// stops the rest of the review. Jira and Confluence checks do not depend
// on this client, so they keep working when the graph call fails.

const GRAPH_UNAVAILABLE = 'Teamwork Graph could not be read';

// Build a graph client around an optional fetcher. The client never
// throws. Every result is { ok: true, goal } or { ok: false, reason }.
function createGraphClient(fetcher) {
  async function getGoal(goalId) {
    if (!goalId) {
      return { ok: false, reason: 'no goal id was supplied' };
    }
    if (typeof fetcher !== 'function') {
      return { ok: false, reason: GRAPH_UNAVAILABLE + ': no graph fetcher is wired in this build' };
    }
    try {
      const goal = await fetcher(goalId);
      if (!goal || typeof goal !== 'object') {
        return { ok: false, reason: 'goal ' + goalId + ' was not returned by the graph' };
      }
      return { ok: true, goal };
    } catch (err) {
      return { ok: false, reason: GRAPH_UNAVAILABLE + ': ' + (err && err.message ? err.message : 'call failed') };
    }
  }

  return { getGoal };
}

// Resolve the goal links of one project through the graph client.
// Links that already carry embedded goal data, as the local fixture
// does, pass through unchanged. Links that carry only a goal id are
// read through the client. A goal that cannot be read becomes
// goal: 'unavailable', which the core reports as a goal-unavailable
// finding, with the reason kept on the link. Never throws.
async function resolveGoalLinks(links, graph) {
  const out = [];
  for (const link of links || []) {
    if (link.type !== 'goal') {
      out.push(link);
      continue;
    }
    if (link.goal && typeof link.goal === 'object') {
      out.push(link);
      continue;
    }
    if (link.goal === 'unavailable') {
      out.push(link);
      continue;
    }
    const client = graph || createGraphClient(null);
    const result = await client.getGoal(link.goalId || link.id);
    if (result.ok) {
      out.push({ ...link, goal: result.goal });
    } else {
      out.push({ ...link, goal: 'unavailable', goalUnavailableReason: result.reason });
    }
  }
  return out;
}

// Resolve the goal links of every issue in a project. Returns a new
// project object with the same issues and people, and links resolved
// through the graph. Never throws, and never changes non-goal links.
async function resolveProjectGoals(project, graph) {
  const links = project.links || {};
  const resolved = {};
  for (const key of Object.keys(links)) {
    resolved[key] = await resolveGoalLinks(links[key], graph);
  }
  return { ...project, links: resolved };
}

module.exports = { createGraphClient, resolveGoalLinks, resolveProjectGoals, GRAPH_UNAVAILABLE };
