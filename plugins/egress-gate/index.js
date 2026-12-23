/**
 * EGRESS GATE PLUGIN.
 *
 * The thin layer. This file does three things and no more: subscribe to the
 * lifecycle events, mount the routes a human needs to answer an approval, and
 * delegate. Every decision lives in ./lib/, which is this repo's convention --
 * route handlers delegate, lib modules hold the logic.
 *
 * WHAT IT DOES. On session:created it installs ONE request gate on the user's
 * BrowserContext. From that moment every request that page makes -- the first
 * navigation, later navigations, assets, popups, and anything a button's
 * onclick fires with fetch() -- is checked at the moment of egress, before the
 * bytes leave. GET/HEAD/OPTIONS pass silently. POST/PUT/PATCH/DELETE (and any
 * verb outside the known-safe set) never pass silently: already approved for
 * this session -> allow and record; otherwise raise the approval surface and
 * WAIT; unavailable, denied, timed out or errored -> REFUSE.
 *
 * NO SERVER.JS CHANGES. Everything here rides the existing plugin contract
 * (lib/plugins.js: register(app, ctx, config), ctx.events) and the existing
 * event bus, and session:created is emitted via emitAsync at server.js:1376 --
 * after sessions.set(key, created) and before the context can produce a page,
 * so no request can escape the gate.
 *
 * WHY CONTEXT.LEVEL AND NOT page.route(). Installing both means Playwright
 * decides which handler wins, by registration order, which is not a property
 * anyone can read off this code. One handler, one coverage statement. See
 * ./lib/gate.js for the full argument.
 */
import { createEgressGate } from './lib/gate.js';
import { createApprovalSurface } from './lib/approval.js';
import { createAuditLog } from './lib/audit.js';
import { CANARY_HOST, CHROME_SCOPE, createArmedState, SCOPE } from './lib/armed.js';
import { createFloor, CLOSED_PREFS } from './lib/floor.js';
import { createHoldingProxy } from './lib/proxy.js';
import { createAdviser } from './lib/adviser.js';
import { createDiary } from './lib/diary.js';
import { REASONS } from './lib/policy.js';
import { SCOPES } from './lib/approval.js';
import { createMacAsker } from './lib/asker.js';
import { readDetails } from './lib/details.js';
import { parseRules } from './lib/siterules.js';
import './addon/rules.js';

/**
 * The gate waits inside the click's own action budget. A page.route() handler
 * is awaited while withTabLock() still holds the tab, so an approval that
 * outlasts HANDLER_TIMEOUT_MS turns into a tab_timeout that destroys the tab
 * mid-decision. Leave headroom, and refuse rather than outlive the budget.
 */
const APPROVAL_HEADROOM_MS = 5000;

/**
 * If anything about the gate can't be set up (settings that don't parse, a rule that makes no sense, a details file that
 * can't be read, a part that won't start), the server must not carry on without it. The plugin loader would: it logs a
 * plugin that fails and moves on. So the failure stops here, and every browser session is refused with the reason.
 */
export async function register(app, ctx, pluginConfig = {}) {
  let ready;
  try {
    if (ctx.plugin?.settingsError) throw new Error(`the settings file can't be used: ${ctx.plugin.settingsError}`);
    if (pluginConfig.enabled === false) { ctx.log('info', 'egress gate disabled by plugin config', { plugin: 'egress-gate' }); return; }
    const rules = parseRules(pluginConfig.rules);
    const details = pluginConfig.detailsFile === undefined || pluginConfig.detailsFile === null ? null : readDetails(pluginConfig.detailsFile, { uploadsDir: ctx.config?.uploadsDir, log: ctx.log });
    if (pluginConfig.browserWide === false && (rules.any || details?.count)) throw new Error('site rules and your private details need "browserWide" to be on');
    if (ctx.config?.browserEngine === 'chrome') {
      if (pluginConfig.browserWide === false) throw new Error('on Chrome "browserWide" must stay on: the page-level gate alone would miss requests');
      if (ctx.proxyPool) throw new Error('on Chrome an outside proxy (PROXY_HOST) is not supported yet');
    }
    ready = { rules, details };
    await setUp(app, ctx, pluginConfig, ready);
  } catch (err) {
    lock(app, ctx, `BotLeash is refusing everything because ${ready?.details ? ready.details.hide(String(err?.message)) : err?.message}`);
  }
}

function lock(app, ctx, why) {
  ctx.log('error', why, { plugin: 'egress-gate' });
  ctx.events.on('session:created', async ({ userId }) => {
    try { await ctx.destroySession(userId, { reason: 'egress_gate_locked' }); } catch { /* gone already, which is what we want */ }
    throw new Error(why);
  });
  app.get('/egress-gate/armed', ctx.auth(), (_req, res) => { res.status(503).json({ armed: false, locked: why }); });
}

async function setUp(app, ctx, pluginConfig, { rules, details }) {
  const { events, log, config, sessions, auth } = ctx;
  const hide = details?.hide ?? ((v) => v);
  // Page addresses also reach the server's own log. Take the details out of those too.
  if (details?.count) ctx.addLogFilter?.((line) => hide(JSON.parse(JSON.stringify(line))));

  const enabled = true;

  const handlerTimeoutMs = Number(config?.handlerTimeoutMs) || 30000;
  const configuredTimeout = Number(pluginConfig.timeoutMs) || 0;
  const maxWait = Math.max(1000, handlerTimeoutMs - APPROVAL_HEADROOM_MS);
  const timeoutMs = configuredTimeout > 0 ? Math.min(configuredTimeout, maxWait) : maxWait;
  if (configuredTimeout > maxWait) {
    log('warn', 'egress gate approval timeout clamped below the action budget', {
      configured: configuredTimeout,
      clampedTo: timeoutMs,
      handlerTimeoutMs,
    });
  }

  const mode = pluginConfig.mode === 'passive' ? 'passive' : 'ask';
  const audit = createAuditLog({
    capacity: Number(pluginConfig.auditCapacity) || 1000,
    hide,
  });
  // approvals: "mac" = only the person at the Mac, by pop-up; the web route cannot approve. "web" = the old way.
  // Only the exact word "web" opens the web route: a setting left out or misspelt must not let the agent say yes to itself.
  const approvalsBy = pluginConfig.approvals === 'web' ? 'web' : 'mac';
  if (![undefined, 'mac', 'web'].includes(pluginConfig.approvals)) log('warn', 'egress gate does not know that approvals setting, using "mac"', { approvals: String(pluginConfig.approvals) });
  const asker = approvalsBy === 'mac'
    ? createMacAsker({ settle: (id, answer) => approval.settle(id, answer), log, maxOpen: Number(pluginConfig.maxQuestions) || 2 })
    : null;
  const approval = createApprovalSurface({ timeoutMs, mode, log, hide, onPending: asker ? asker.show : null });

  /**
   * Recover the tabId for the audit by reverse lookup from the live session
   * map, so attribution does not need a second route handler competing for the
   * same request. Returns null when the page is not a managed tab (a popup
   * before it is registered, or a page created by some other path).
   */
  function resolveTabId({ userId, request }) {
    let page = null;
    try {
      page = request?.frame?.()?.page?.() ?? null;
    } catch {
      return { tabId: null };
    }
    if (!page) return { tabId: null };
    const session = sessions.get(ctx.normalizeUserId ? ctx.normalizeUserId(userId) : String(userId));
    if (!session?.tabGroups) return { tabId: null };
    for (const group of session.tabGroups.values()) {
      for (const [tabId, tabState] of group) {
        if (tabState?.page === page) return { tabId };
      }
    }
    return { tabId: null };
  }

  // The lasting log: every held request with its outcome, every page opened, and every read that carries data.
  const diary = pluginConfig.diaryDir ? createDiary({ dir: pluginConfig.diaryDir, keepDays: Number(pluginConfig.diaryDays) || 90, log }) : null;
  if (diary) audit.subscribe(diary);

  let adviser = null;
  if (pluginConfig.adviser?.enabled === true) {
    if (config?.adviserApiKey) adviser = createAdviser({ ...pluginConfig.adviser, apiKey: config.adviserApiKey, log });
    else log('warn', 'egress gate adviser is on but has no key; every held request goes to a person');
  }

  /** The open tab a held request came from, and what it says. Null unless exactly one tab matches. */
  async function pageOf({ userId, address, plain = false }) {
    const session = sessions.get(ctx.normalizeUserId ? ctx.normalizeUserId(userId) : String(userId));
    const same = [];
    for (const group of session?.tabGroups?.values() ?? []) for (const [tabId, t] of group) if (t?.page?.url?.() === address) same.push({ tabId, page: t.page });
    if (!address || same.length !== 1) return null;
    if (!adviser || plain) return { tabId: same[0].tabId };
    const read = same[0].page.evaluate(() => ({ title: document.title, words: (document.body?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 2000) }));
    read.catch(() => {});
    const seen = await Promise.race([read, new Promise((r) => { setTimeout(() => r(null), 1500).unref?.(); })]);
    return { tabId: same[0].tabId, ...seen };
  }

  // The browser-wide hold is on unless switched off by name. If it cannot start, this throws and register() refuses
  // every session, so the gate is not quietly left covering less than it says.
  const floorStats = {};
  let floor = null; let gate = null; let proxy = null;
  const chrome = config?.browserEngine === 'chrome';
  if (pluginConfig.browserWide !== false) {
    floor = createFloor({
      approval, audit, log, details, rules, adviser, pageOf, onlyLayer: chrome, onRead: (row) => diary?.(row), stats: floorStats,
      noteSeen: (r) => gate?.noteSeen(r),
      onRestart: async (userIds) => {
        approval.refuseWhere(() => true, REASONS.APPROVAL_DENIED);
        for (const userId of new Set([...userIds, ...sessions.keys()])) await destroyUnarmedSession(userId);
      },
      onQuiet: async (userIds) => { for (const userId of userIds) await destroyUnarmedSession(userId); },
    });
    const addon = await floor.start({ addon: !chrome });
    if (chrome) proxy = holdChrome(); else floor.watchQuiet();
    events.on('browser:configuring', async ({ launch }) => {
      if (proxy) { const o = await proxy.launchOptions(); launch.proxy = o.proxy; launch.args = [...(launch.args ?? []), ...o.args]; return; }
      floor.newBrowser();
      launch.addons = [...(launch.addons ?? []), addon];
      launch.firefox_user_prefs = { ...(launch.firefox_user_prefs ?? {}), ...CLOSED_PREFS };
    });
    events.on('server:shutdown', () => { proxy?.stop(); floor.stop(); });
  }
  gate = createEgressGate({ approval, audit, resolveTabId, log, floor });

  /** Chrome: one proxy per session, so every request arrives already labelled with whose it is. */
  function holdChrome() {
    const made = createHoldingProxy({
      ask: (q) => floor.answer(q), log, canaryHost: CANARY_HOST, notable: globalThis.holdRules.notable,
      noteSeen: (r) => gate?.noteSeen(r),
      // Skip what floor.answer() writes down itself, so nothing is in the diary twice.
      onRead: (n) => { if (!(rules.askNewSites && n.type === 'main_frame') && !details?.find(n.url)?.length) floor.note(n); },
      pageFor,
    });
    events.on('session:creating', async ({ userId, contextOptions }) => {
      contextOptions.proxy = { server: (await made.session(userId)).server };
    });
    return made;
  }

  /**
   * The page a Chrome request came from. Chrome only tells us the referrer, which a page can switch off and which names
   * a frame rather than the tab around it. So if it isn't one of this session's open tabs, and a tab is open on a
   * "never pay" site, assume that one: the rule may then refuse a payment it needn't have, but never miss one.
   */
  function pageFor(userId, headers) {
    const from = headers.referer ?? (headers.origin && headers.origin !== 'null' ? headers.origin : null);
    const tabs = [];
    try { for (const p of sessions.get(userId)?.context.pages() ?? []) tabs.push(p.url()); } catch { /* closing */ }
    const site = (u) => { try { return new URL(u).origin; } catch { return null; } };
    if (from && tabs.some((t) => site(t) === site(from))) return from;
    return tabs.find((t) => rules.neverPayHere(t, t, null)) ?? from;
  }

  /**
   * The armed assertion. It answers one question an operator can act on: is the
   * gate provably in front of this session's egress right now? It is not a
   * second layer -- it is the thing that refuses to let "the gate is installed"
   * pass for "the gate works".
   */
  const armed = createArmedState({
    // On Chrome the proxy is the only layer. A page-level route as well would ask every question twice.
    gate: chrome ? { ...gate, installOnContext: async () => false, installWebSocketRoute: async () => false } : gate,
    ...(chrome && { watch: false, scope: CHROME_SCOPE }),
    log,
    enabled,
    lookupSession: (userId) => sessions.get(ctx.normalizeUserId ? ctx.normalizeUserId(userId) : String(userId)),
    destroySession: async (userId, opts) => {
      try {
        return await ctx.destroySession(userId, opts);
      } catch {
        // A session already gone is the state we wanted. Saying "failed" here
        // would train the reader to ignore the field.
        return true;
      }
    },
    canaryTimeoutMs: Number(pluginConfig.canaryTimeoutMs) || 5000,
  });

  /**
   * A gate that proves itself for one session and not the next is worse than no
   * assertion, so a disarm anywhere turns the gauge red and takes the affected
   * session down. enforce() is idempotent per user.
   */
  let armedGauge = null;
  try {
    armedGauge = await ctx.createMetric('gauge', {
      name: 'camofox_egress_gate_armed',
      help: '1 when the egress gate is proven armed on every live session, 0 otherwise',
    });
  } catch {
    armedGauge = null;
  }

  function publishArmedMetric() {
    try {
      armedGauge?.set(armed.snapshot().armed ? 1 : 0);
    } catch {
      /* metrics are observability, never a control path */
    }
  }

  // --- lifecycle ---------------------------------------------------------------
  // emitAsync: the server awaits this before the context can create a page, so
  // there is no window in which an ungated request can be issued.
  events.on('session:created', async ({ userId, context }) => {
    try {
      const result = await armed.arm(context, { userId });
      if (result.armed && floor && !(await floor.prove(context, { userId }))) {
        armed.forget(userId);
        throw Object.assign(new Error(floor.status().restarted ? 'this browser restarts the hold whenever a page opens, so it cannot be trusted; use Camoufox 156.0.1-beta.36' : 'the browser-wide hold did not catch its test request'), { reason: 'browser-wide-hold-not-proved' });
      }
      publishArmedMetric();
      if (result.armed) return;

      /**
       * THIS is the fail-closed path, and the ordering matters. server.js
       * already did sessions.set(key, created) before emitting this event, so
       * a session that stays registered is a session that will serve pages
       * from an ungated context. Tear it down before it can.
       */
      log('error', 'egress gate is NOT armed; destroying the session', {
        userId,
        reason: result.reason ?? 'gate-disabled',
      });
      await destroyUnarmedSession(userId);
    } catch (err) {
      // arm() THROWS rather than returning armed:false for every way it can
      // fail to prove itself, so this catch is the normal failure path, not an
      // edge case. A gate that failed to prove itself is a gate that is not
      // there: say so loudly, and do not let the session run ungated at all.
      log('error', 'egress gate FAILED to arm on session context; destroying the session', {
        userId,
        reason: err?.reason ?? 'arm-failed',
        error: err?.message,
      });
      await destroyUnarmedSession(userId);
    }
  });

  async function destroyUnarmedSession(userId) {
    try {
      await ctx.destroySession(userId, { reason: 'egress_gate_not_armed' });
    } catch (err) {
      log('error', 'egress gate could not destroy an unarmed session', {
        userId,
        error: err?.message,
      });
    }
  }

  // A tab that dies takes its pending approvals with it: nobody is going to
  // answer a question about a page that no longer exists, and a waiter left
  // hanging is a waiter holding a lock.
  events.on('tab:destroyed', ({ userId, tabId }) => {
    approval.refuseWhere(
      (r) => tabId != null && String(r.tabId) === String(tabId),
      REASONS.APPROVAL_DENIED,
    );
    approval.refuseWhere(
      (r) => userId != null && String(r.userId) === String(userId),
      REASONS.APPROVAL_DENIED,
    );
  });

  events.on('session:destroyed', ({ userId }) => {
    approval.forgetSession(userId);
    // Drop the watcher and its timers. A late timer firing for a session we
    // closed on purpose would raise an alarm about our own cleanup.
    armed.forget(userId);
    floor?.forget(userId);
    proxy?.forget(userId);
    approval.refuseWhere(
      (r) => userId != null && String(r.userId) === String(userId),
      REASONS.APPROVAL_DENIED,
    );
    publishArmedMetric();
  });

  // The watchdog is the only thing that notices a route being removed while the
  // process keeps running. Started here rather than on browser:launched so the
  // assertion exists even if the browser is launched before this plugin
  // registers, and stopped on browser:closed so a stale interval cannot report
  // a disarm for a browser that is gone on purpose.
  armed.startWatchdog();

  // browser:closed is the one event that can invalidate every session at once.
  // Nothing is disarmed here -- the gates were fine -- but nothing is armed
  // either, and the gauge must say so rather than reading stale true.
  events.on('browser:closed', () => {
    armed.stopWatchdog();
    publishArmedMetric();
  });

  // --- the human's side --------------------------------------------------------
  const middleware = auth();

  /**
   * The assertion endpoint. /health-style: 200 when the gate is proven armed,
   * 503 when it is not, body always present so the reason survives a scrape.
   * Deliberately NOT folded into the global /health: that endpoint's contract
   * belongs to the whole server, and a policy decision changing a page's status
   * code is not something to do silently.
   *
   * NOTE: plugin routes are not part of openapi.json. The generator only reads
   * server.js, and every route it knows about is a server.js route -- so there
   * is deliberately no @openapi block here. Documenting this endpoint in README
   * instead of pretending the spec covers it.
   */
  app.get('/egress-gate/armed', middleware, (_req, res) => {
    const snap = armed.snapshot();
    publishArmedMetric();
    const wide = floor
      ? { ...floor.status(), holds: 'every request that sends data, from pages, frames, workers, service workers, beacons and each step of a redirect', refuses: 'web sockets, browser reports, unknown senders and unknown kinds of request', switchedOff: chrome ? ['quic', 'direct connections', 'webrtc outside the proxy'] : Object.keys(CLOSED_PREFS), partial: `reads (GET) are held only when the address or a header carries a card number, or the address names a commitment and carries data${details?.count ? ', or carries one of your listed details' : ''}${rules.askNewSites ? ', or opens a site you have not approved' : ''}`, yourDetails: details?.count ?? 0, rules: { neverPay: rules.neverPay, askNewSites: rules.askNewSites, approvedSites: rules.approvedSites } }
      : { running: false, warning: 'page-level gate only: workers, keepalive and redirects are NOT held' };
    res.status(snap.armed ? 200 : 503).json(hide({ ...snap, browserWide: wide }));
  });

  app.get('/egress-gate/audit', middleware, (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
    const decision = req.query.decision === 'allowed' || req.query.decision === 'refused'
      ? req.query.decision
      : undefined;
    res.json({ entries: audit.list({ limit, decision }) });
  });

  app.get('/egress-gate/stats', middleware, (_req, res) => {
    res.json({ ...gate.stats, ...floorStats, adviser: adviser?.stats() ?? null, approvalsBy, asker: asker?.stats() ?? null, pending: approval.pendingCount(), audit: audit.counts(), mode, timeoutMs });
  });

  app.get('/egress-gate/approvals/pending', middleware, (_req, res) => {
    res.json({ pending: approval.listPending() });
  });

  app.get('/egress-gate/approvals/:id', middleware, (req, res) => {
    const found = approval.listPending().find((p) => p.id === req.params.id);
    if (!found) return res.status(404).json({ error: 'no such pending approval' });
    res.json(found);
  });

  app.post('/egress-gate/approvals/:id', middleware, (req, res) => {
    if (approvalsBy === 'mac') {
      // Only a button on the Mac pop-up can say yes. Anything asking here, including the agent itself, is told no.
      return res.status(403).json({ error: 'approvals come only from the person at the Mac (pop-up); this address cannot approve', approvalsBy });
    }
    const scope = SCOPES.includes(req.body?.scope) ? req.body.scope : 'once';
    const settled = approval.settle(req.params.id, {
      approved: req.body?.approved === true,
      scope,
    });
    if (!settled) {
      // Unknown or already-answered id. 409 rather than a fake 200: a client
      // that retries must be able to tell "I approved it" from "nothing
      // happened", or it will believe a gate that never opened.
      return res.status(409).json({ error: 'no such pending approval, or it was already settled' });
    }
    res.json({ ok: true, approved: req.body?.approved === true, scope });
  });

  app.get('/egress-gate/grants', middleware, (req, res) => {
    const sessionKey = req.query.sessionKey || req.query.userId;
    if (!sessionKey) return res.status(400).json({ error: 'sessionKey or userId required' });
    res.json(hide({ sessionKey: String(sessionKey), grants: approval.listGrants(sessionKey), alsoAgreed: floor?.remembered(sessionKey) ?? [] }));
  });

  app.delete('/egress-gate/grants', middleware, (req, res) => {
    const sessionKey = req.query.sessionKey || req.query.userId;
    if (!sessionKey) return res.status(400).json({ error: 'sessionKey or userId required' });
    approval.forgetSession(sessionKey);
    floor?.forgetYeses(sessionKey);
    res.json({ ok: true });
  });

  log('info', 'egress gate registered', {
    mode,
    timeoutMs,
    headroomMs: APPROVAL_HEADROOM_MS,
    handlerTimeoutMs,
    scope: (chrome ? CHROME_SCOPE : SCOPE).detectionOfRedirectChains,
  });
}
