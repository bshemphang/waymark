import { createRequire } from 'node:module';
import actionsModule from './actions.js';
import { sourceForAction, loadStoredState } from './source.js';

// Direct Forge function handlers for the six Rovo actions, version 0.11.
// One named export per action, wired in manifest.yml as
// handler: resolvers/rovo.<name>. This is the pattern the Atlassian
// Rovo Agent hello world tutorial prescribes: each action maps to
// its own function with a direct named export handler, and the
// handler receives the action inputs as its payload, with a context
// property carrying cloudId and the module key.
//
// The @forge/resolver pattern is NOT used here, and the earlier claim
// that resolver-backed actions are the documented pattern is wrong.
// The resolver dispatches on call.functionKey from the invocation
// event, which UI Kit invoke() supplies as the invoked function name.
// A Rovo action invocation carries no action key in that slot, so
// every action routed through the one resolver function would throw
// "Resolver has no definition". The resolver stays only for UI Kit
// invoke calls from the frontend, which is what it is for.
//
// Each handler takes the payload, loads the stored review state for
// the project, builds the same source the page uses, and calls the
// matching handler in src/resolvers/actions.js. Read only, no LLM,
// no write scope. A second context argument is accepted when the
// runtime passes one, and falls back to payload.context.
const require = createRequire(import.meta.url);
const {
  reviewProject: runReviewProject,
  reviewIssue: runReviewIssue,
  listHighFindings: runListHighFindings,
  checkGoalDrift: runCheckGoalDrift,
  explainFinding: runExplainFinding,
  projectHealth: runProjectHealth,
} = actionsModule;

function actionContext(payload, context) {
  if (context && typeof context === 'object') return context;
  if (payload && payload.context && typeof payload.context === 'object') return payload.context;
  return {};
}

export async function reviewProject(payload, context) {
  const stored = await loadStoredState(payload);
  return runReviewProject(sourceForAction(payload, actionContext(payload, context)), payload || {}, stored);
}

export async function reviewIssue(payload, context) {
  const stored = await loadStoredState(payload);
  return runReviewIssue(sourceForAction(payload, actionContext(payload, context)), payload || {}, stored);
}

export async function listHighFindings(payload, context) {
  const stored = await loadStoredState(payload);
  return runListHighFindings(sourceForAction(payload, actionContext(payload, context)), payload || {}, stored);
}

export async function checkGoalDrift(payload, context) {
  const stored = await loadStoredState(payload);
  return runCheckGoalDrift(sourceForAction(payload, actionContext(payload, context)), payload || {}, stored);
}

export async function explainFinding(payload, context) {
  const stored = await loadStoredState(payload);
  return runExplainFinding(sourceForAction(payload, actionContext(payload, context)), payload || {}, stored);
}

export async function projectHealth(payload, context) {
  const stored = await loadStoredState(payload);
  return runProjectHealth(sourceForAction(payload, actionContext(payload, context)), payload || {}, stored);
}
