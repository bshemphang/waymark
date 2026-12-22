// Waymark headless interaction checks, v0.11.0.
// Drives the real Chromium binary over CDP with Node's built-in
// WebSocket, no Playwright dependency. The Forge bridge is stubbed
// before the bundle loads: window.__bridge.callBridge answers
// getContext, enableTheming, and every invoke() the Custom UI makes,
// with reviews computed in Node from the same core and fixtures the
// backend uses. The app therefore renders exactly as it would on a
// live site, minus the Atlassian chrome around it.
//
// Scenarios, all at a 1398x865 viewport unless noted:
//   A  full page, sample drift: .wm is exactly 1150px, the hero
//      says Needs review 56/100 with real coverage, and at least
//      one Drift Trace card is visible above the fold.
//   B  full page, live KAN with no linked decisions or goals:
//      the hero says Partial check, never Safe to ship, and the
//      all-clear box is amber.
//   C  snooze honesty: one high finding, health 92, coverage
//      complete. Snoozing it must show Safe except 1 snoozed with
//      Raw 92 / Open 100, never pure green.
//   D  project page compact mode at a 1000px viewport: no project
//      picker, no headline, no horizontal overflow, hero present.
//   E  inside a 1338px iframe, as Forge serves it: .wm is exactly
//      1150px, so the live width question is settled in a real
//      browser, standalone and framed.
// Run: node scripts/qa-v0.11.mjs. Exits non-zero on any failure.
import { spawn, execSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const drift = require('../src/core/drift.js');
const sampleProject = require('../src/fixtures/sample-project.js');
const sampleCleanProject = require('../src/fixtures/sample-clean-project.js');

const CHROME = process.env.HOME + '/.cache/ms-playwright/chromium-1148/chrome-linux/chrome';
const PORT = 8931;
const DEBUG_PORT = 9331;
const SHOTS_DIR = join(process.env.HOME, 'workspace', 'waymark-screenshots');

const NOW = '2026-12-04T09:00:00.000Z';

function reviewFor(project) {
  const result = drift.checkProject(project, NOW, {});
  result.readiness = drift.readiness(result.openHealthScore, result.openFindings, result.coverage, {
    count: result.snoozedCount,
    high: result.snoozedHighCount,
  });
  result.source = 'live';
  result.dataNotes = [];
  return result;
}

const demoReview = reviewFor(sampleProject);
demoReview.source = 'demo';
const cleanReview = reviewFor(sampleCleanProject);
cleanReview.source = 'clean';

function kanIssue(key) {
  return {
    key,
    status: 'To Do',
    statusCategory: 'new',
    assigneeAccountId: 'user-active',
    createdAt: '2026-11-20T09:00:00.000Z',
    updatedAt: '2026-11-28T09:00:00.000Z',
    dueDate: '2026-12-15T09:00:00.000Z',
    lastCommentAt: '2026-11-28T09:00:00.000Z',
    onTrack: true,
    hasEvidence: false,
  };
}

const kanProject = {
  key: 'KAN',
  graphAttempted: true,
  people: { 'user-active': { displayName: 'Asha', active: true } },
  issues: [kanIssue('KAN-1'), kanIssue('KAN-2'), kanIssue('KAN-3')],
  links: {},
};
const kanReview = reviewFor(kanProject);

// One high finding, coverage complete: the snooze honesty case.
const snoozeProject = {
  key: 'KAN',
  graphAttempted: true,
  people: { 'user-active': { displayName: 'Asha', active: true } },
  issues: [kanIssue('KAN-1')],
  links: {
    'KAN-1': [
      {
        type: 'decision-page',
        id: 'page-1',
        page: { title: 'Checkout decision', updatedAt: '2026-11-29T09:00:00.000Z', author: 'Maya', versionNumber: 7, url: 'https://example.test/page-1' },
      },
      {
        type: 'goal',
        id: 'goal-1',
        goal: { title: 'Ship checkout', status: 'on-track', updatedAt: '2026-11-20T09:00:00.000Z', url: 'https://example.test/goal-1' },
      },
    ],
  },
};
const snoozeReview = reviewFor(snoozeProject);

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

function serve() {
  const base = join(root, 'static', 'waymark-ui');
  const frameHtml = '<!DOCTYPE html><html><body style="margin:0"><iframe src="/index.html" style="width:1338px;height:865px;border:0;display:block"></iframe></body></html>';
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const path = req.url === '/' ? '/index.html' : req.url.split('?')[0];
      if (path === '/frame.html') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(frameHtml);
        return;
      }
      try {
        const body = readFileSync(join(base, path));
        res.writeHead(200, { 'Content-Type': MIME[extname(path)] || 'application/octet-stream' });
        res.end(body);
      } catch (err) {
        res.writeHead(404);
        res.end('not found');
      }
    });
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttp(url, tries) {
  for (let i = 0; i < (tries || 50); i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch (err) {
      // Not up yet.
    }
    await sleep(200);
  }
  return false;
}

// Minimal CDP client over Node's built-in WebSocket.
class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (msg) => {
      const data = JSON.parse(msg.data);
      if (data.id && this.pending.has(data.id)) {
        const { resolve, reject } = this.pending.get(data.id);
        this.pending.delete(data.id);
        if (data.error) reject(new Error(data.error.message));
        else resolve(data.result);
      } else if (data.method) {
        this.events.push(data);
      }
    };
  }

  send(method, params, sessionId) {
    const id = this.nextId;
    this.nextId += 1;
    const payload = { id, method, params: params || {} };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    this.ws.close();
  }
}

function stubSource(context, liveReview) {
  const data = { context, demoReview, cleanReview, liveReview };
  return `
window.__qaData = ${JSON.stringify(data)};
window.__bridge = { callBridge: async (method, payload) => {
  if (method === 'getContext') return window.__qaData.context;
  if (method === 'enableTheming') return true;
  if (method === 'invoke') {
    const fn = payload.functionKey;
    const p = payload.payload || {};
    if (fn === 'getHealth') return { ok: true, app: 'waymark', version: '0.11.0' };
    if (fn === 'getDriftReview') {
      if (p.mode === 'demo') return window.__qaData.demoReview;
      if (p.mode === 'clean') return window.__qaData.cleanReview;
      return window.__qaData.liveReview;
    }
    if (fn === 'listProjects') return { projects: [{ key: 'KAN', name: 'Waymaker' }] };
    if (fn === 'getReviewState') return { projectKey: p.projectKey, reviewed: [], snoozed: [], stored: true };
    if (fn === 'setReviewState') return { stored: true };
    if (fn === 'getAuditHistory') return { projectKey: p.projectKey, runs: [], stored: true };
    if (fn === 'recordAuditRun') return { projectKey: p.projectKey, runs: [], stored: true };
    if (fn === 'clearAuditHistory') return { projectKey: p.projectKey, runs: [], stored: true };
    if (fn === 'getLastProject') return { projectKey: null, stored: false };
    if (fn === 'setLastProject') return { stored: true };
    if (fn === 'getThemePreference') return { theme: 'auto', stored: false };
    if (fn === 'setThemePreference') return { stored: true };
    return { error: 'unknown function ' + fn };
  }
  return null;
}};`;
}

const FULL_CONTEXT = {
  extension: { type: 'global:fullPage' },
  cloudId: 'cloud-test',
  siteUrl: 'https://waymaker-app.atlassian.net',
  accountId: 'user-test',
  theme: { colorMode: 'light' },
};

const PROJECT_CONTEXT = {
  extension: { type: 'jira:projectPage', project: { key: 'KAN' } },
  cloudId: 'cloud-test',
  siteUrl: 'https://waymaker-app.atlassian.net',
  accountId: 'user-test',
  theme: { colorMode: 'light' },
};

let failures = 0;

function check(name, ok, detail) {
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail !== undefined ? ' (' + detail + ')' : ''));
  if (!ok) failures += 1;
}

async function newTarget(cdp, url) {
  const res = await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/new?about:blank', { method: 'PUT' });
  const target = await res.json();
  const session = await cdp.send('Target.attachToTarget', { targetId: target.id, flatten: true });
  const sessionId = session.sessionId;
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.navigate', { url }, sessionId);
  return sessionId;
}

async function evaluate(cdp, sessionId, expression) {
  const out = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (out.exceptionDetails) throw new Error('evaluate failed: ' + JSON.stringify(out.exceptionDetails).slice(0, 400));
  return out.result.value;
}

async function waitFor(cdp, sessionId, expression, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 10000);
  for (;;) {
    const value = await evaluate(cdp, sessionId, expression).catch(() => false);
    if (value) return true;
    if (Date.now() > deadline) return false;
    await sleep(200);
  }
}

async function shot(cdp, sessionId, name) {
  const out = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  mkdirSync(SHOTS_DIR, { recursive: true });
  writeFileSync(join(SHOTS_DIR, name), Buffer.from(out.data, 'base64'));
}

async function pickSample(cdp, sessionId, value) {
  await evaluate(cdp, sessionId, `(function () {
    const sel = document.querySelector('.wm-toolbar select');
    if (!sel) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
    setter.call(sel, '${value}');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

async function main() {
  const server = await serve();
  const profile = '/tmp/waymark-qa-profile-' + process.pid;
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });
  try {
    if (!await waitForHttp('http://127.0.0.1:' + DEBUG_PORT + '/json/version')) {
      throw new Error('Chromium did not start a debug port');
    }
    const version = await (await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/version')).json();
    const cdp = new Cdp(version.webSocketDebuggerUrl);
    await cdp.ready;

    // Scenario A: full page, sample drift.
    {
      const sessionId = await newTarget(cdp, 'http://127.0.0.1:' + PORT + '/index.html');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1398, height: 865, deviceScaleFactor: 1, mobile: false }, sessionId);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: stubSource(FULL_CONTEXT, kanReview) }, sessionId);
      await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/index.html' }, sessionId);
      const loaded = await waitFor(cdp, sessionId, `!!document.querySelector('.wm-toolbar select')`, 10000);
      check('A full page loads and shows the project picker', loaded);
      await pickSample(cdp, sessionId, '__demo__');
      const hero = await waitFor(cdp, sessionId, `document.querySelector('.wm-hero') && document.querySelector('.wm-hero').textContent.includes('Needs review')`, 10000);
      check('A sample drift hero says Needs review', hero);
      const m = await evaluate(cdp, sessionId, `(function () {
        const wm = document.querySelector('.wm');
        const hero = document.querySelector('.wm-hero');
        const cards = Array.from(document.querySelectorAll('.wm-trace'));
        const visible = cards.filter((c) => { const r = c.getBoundingClientRect(); return r.top < 865 && r.bottom > 0; }).length;
        const firstTop = cards.length ? Math.round(cards[0].getBoundingClientRect().top) : null;
        return {
          wmWidth: wm ? Math.round(wm.getBoundingClientRect().width) : null,
          bodyWidth: Math.round(document.body.getBoundingClientRect().width),
          heroText: hero ? hero.textContent : '',
          cards: cards.length,
          visibleAboveFold: visible,
          firstCardTop: firstTop,
          themeInHeader: !!document.querySelector('.wm-head-row .wm-theme'),
          themeInToolbar: !!document.querySelector('.wm-toolbar .wm-theme'),
          reviewedKpi: (document.querySelector('.wm-kpis') || { textContent: '' }).textContent,
        };
      })()`);
      check('A .wm is exactly 1150px at a 1398px viewport', m.wmWidth === 1150, 'width ' + m.wmWidth);
      check('A hero carries the coverage counts', m.heroText.includes('Checked 14 Jira issues') && m.heroText.includes('1 linked decision') && m.heroText.includes('3 goals'), m.heroText.slice(0, 120));
      check('A hero shows 56 / 100', m.heroText.includes('56 / 100'));
      check('A at least 1 Drift Trace card is visible above the fold', m.visibleAboveFold >= 1, m.visibleAboveFold + ' of ' + m.cards + ' cards, first top ' + m.firstCardTop);
      check('A theme control is in the header row, not the toolbar', m.themeInHeader && !m.themeInToolbar);
      check('A Reviewed KPI reads reviewed out of total', m.reviewedKpi.includes('Reviewed') && m.reviewedKpi.includes('0 / 9'), m.reviewedKpi.replace(/\s+/g, ' ').slice(0, 80));
      await shot(cdp, sessionId, 'waymark-0.11.0-full-page-sample-drift.png');
    }

    // Scenario B: full page, live KAN with nothing linked.
    {
      const sessionId = await newTarget(cdp, 'http://127.0.0.1:' + PORT + '/index.html');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1398, height: 865, deviceScaleFactor: 1, mobile: false }, sessionId);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: stubSource(FULL_CONTEXT, kanReview) }, sessionId);
      await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/index.html' }, sessionId);
      await waitFor(cdp, sessionId, `!!document.querySelector('.wm-toolbar select')`, 10000);
      await pickSample(cdp, sessionId, 'KAN');
      const hero = await waitFor(cdp, sessionId, `document.querySelector('.wm-hero') && document.querySelector('.wm-hero').textContent.includes('Partial check')`, 10000);
      check('B KAN hero says Partial check', hero);
      const m = await evaluate(cdp, sessionId, `(function () {
        const hero = document.querySelector('.wm-hero');
        const clear = document.querySelector('.wm-clear');
        return {
          heroText: hero ? hero.textContent : '',
          clearPartial: clear ? clear.className.includes('wm-clear--partial') : false,
          clearText: clear ? clear.textContent : '',
        };
      })()`);
      check('B hero never says Safe to ship', !m.heroText.includes('Safe to ship'), m.heroText.slice(0, 120));
      check('B hero states the missing coverage', m.heroText.includes('0 linked decisions') && m.heroText.includes('0 goals'));
      check('B all-clear box is amber Partial check', m.clearPartial && m.clearText.includes('Partial check'));
      await shot(cdp, sessionId, 'waymark-0.11.0-full-page-kan.png');
    }

    // Scenario C: snooze honesty.
    {
      const sessionId = await newTarget(cdp, 'http://127.0.0.1:' + PORT + '/index.html');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1398, height: 865, deviceScaleFactor: 1, mobile: false }, sessionId);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: stubSource(FULL_CONTEXT, snoozeReview) }, sessionId);
      await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/index.html' }, sessionId);
      await waitFor(cdp, sessionId, `!!document.querySelector('.wm-toolbar select')`, 10000);
      await pickSample(cdp, sessionId, 'KAN');
      const before = await waitFor(cdp, sessionId, `document.querySelector('.wm-hero') && document.querySelector('.wm-hero').textContent.includes('Needs review')`, 10000);
      check('C single-finding project starts at Needs review 92', before);
      await evaluate(cdp, sessionId, `(function () {
        const btns = Array.from(document.querySelectorAll('.wm-trace-actions button'));
        const snooze = btns.find((b) => b.textContent.includes('Snooze'));
        if (snooze) snooze.click();
        return !!snooze;
      })()`);
      const after = await waitFor(cdp, sessionId, `document.querySelector('.wm-hero') && document.querySelector('.wm-hero').textContent.includes('Safe except 1 snoozed')`, 10000);
      check('C snoozing the high finding shows Safe except 1 snoozed', after);
      const m = await evaluate(cdp, sessionId, `(function () {
        const hero = document.querySelector('.wm-hero');
        return { heroText: hero ? hero.textContent : '' };
      })()`);
      check('C hero shows both scores Raw 92 / Open 100', m.heroText.includes('Raw 92 / Open 100') && m.heroText.includes('1 snoozed'), m.heroText.slice(0, 140));
      check('C hero never shows pure green Safe to ship', !m.heroText.includes('Safe to ship'));
      await shot(cdp, sessionId, 'waymark-0.11.0-snooze-amber.png');
    }

    // Scenario D: project page compact mode at a 1000px viewport.
    {
      const sessionId = await newTarget(cdp, 'http://127.0.0.1:' + PORT + '/index.html');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 865, deviceScaleFactor: 1, mobile: false }, sessionId);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: stubSource(PROJECT_CONTEXT, kanReview) }, sessionId);
      await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/index.html' }, sessionId);
      const hero = await waitFor(cdp, sessionId, `!!document.querySelector('.wm-hero')`, 10000);
      check('D project page auto-runs and shows the hero', hero);
      const m = await evaluate(cdp, sessionId, `(function () {
        const wm = document.querySelector('.wm');
        return {
          wmWidth: wm ? Math.round(wm.getBoundingClientRect().width) : null,
          clientWidth: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
          hasPicker: !!document.querySelector('.wm-toolbar select'),
          hasH1: !!document.querySelector('h1'),
          hasTagline: !!document.querySelector('.wm-tagline'),
          hasRerun: Array.from(document.querySelectorAll('.wm-toolbar button')).some((b) => b.textContent.includes('Re-run audit')),
        };
      })()`);
      check('D no project picker on the project page', !m.hasPicker);
      check('D no headline or tagline on the project page', !m.hasH1 && !m.hasTagline);
      check('D Re-run audit control is present', m.hasRerun);
      // The container fills the layout viewport, which is the
      // viewport minus the vertical scrollbar, with no overflow.
      check('D container shrinks below 1150px with no horizontal overflow', m.wmWidth === m.clientWidth && m.scrollWidth <= 1000, 'wm ' + m.wmWidth + ', clientWidth ' + m.clientWidth + ', scrollWidth ' + m.scrollWidth);
      await shot(cdp, sessionId, 'waymark-0.11.0-project-tab-kan.png');
    }

    // Scenario E: inside a 1338px iframe, as Forge serves it.
    {
      const sessionId = await newTarget(cdp, 'http://127.0.0.1:' + PORT + '/index.html');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1398, height: 865, deviceScaleFactor: 1, mobile: false }, sessionId);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: stubSource(FULL_CONTEXT, kanReview) }, sessionId);
      await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/frame.html' }, sessionId);
      const ready = await waitFor(cdp, sessionId, `!!document.querySelector('iframe') && !!document.querySelector('iframe').contentDocument && !!document.querySelector('iframe').contentDocument.querySelector('.wm-toolbar select')`, 10000);
      check('E framed app loads the picker', ready);
      await evaluate(cdp, sessionId, `(function () {
        const frame = document.querySelector('iframe').contentDocument;
        const sel = frame.querySelector('.wm-toolbar select');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, '__demo__');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      const hero = await waitFor(cdp, sessionId, `!!document.querySelector('iframe').contentDocument.querySelector('.wm-hero')`, 10000);
      check('E framed sample drift renders the hero', hero);
      const m = await evaluate(cdp, sessionId, `(function () {
        const frame = document.querySelector('iframe').contentDocument;
        const wm = frame.querySelector('.wm');
        return { wmWidth: wm ? Math.round(wm.getBoundingClientRect().width) : null };
      })()`);
      check('E .wm is exactly 1150px inside a 1338px iframe', m.wmWidth === 1150, 'width ' + m.wmWidth);
    }

    cdp.close();
  } finally {
    chrome.kill();
    server.close();
    try { execSync('rm -rf ' + profile); } catch (err) { /* best effort */ }
  }

  console.log(failures === 0 ? 'QA v0.11.0: all checks passed.' : 'QA v0.11.0: ' + failures + ' check(s) failed.');
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('QA harness failed: ' + (err && err.message ? err.message : err));
  process.exit(1);
});
