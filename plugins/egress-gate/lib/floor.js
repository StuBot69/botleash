/**
 * THE BROWSER-WIDE HOLD.
 *
 * context.route() only sees requests Playwright chooses to show it. Measured with probes/measure_send_routes.mjs on
 * Camoufox 156.0.1-beta.36, seven ordinary ways of sending data never reached it: keepalive requests, web workers,
 * shared workers, service workers, browser reports, and the later steps of a redirect.
 *
 * A small add-on inside the browser sees all of them, before the route does, and holds each one until this module says
 * yes. Two layers, one question: an approval here leaves a pass for that exact request (same session, method, address
 * and contents), usable once, so the route layer behind it does not ask again. If the two disagree, it asks.
 *
 * Fails closed: no answer, wrong key, unknown sender, unknown kind of request, or the add-on going quiet all refuse.
 *
 * The add-on must start once and stay up. If it restarts, the browser LETS GO of whatever it was holding. Measured
 * 22 Dec 2026: Camoufox 152 reinstalls add-ons every time any page opens, and up to 9 of 24 requests got out that way.
 * (156 installs them once.) So a second start in one browser means the hold cannot be trusted: refuse everything, end
 * every session, and stay that way until a new browser is launched. A request already let go cannot be called back.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describeBody, formKey, plainUrl } from './facts.js';
import { decide, normalizeMethod, REASONS } from './policy.js';

const ADDON = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'addon');
/** Kinds of request a person can sensibly be asked about. Anything else is refused and logged, never guessed at. */
export const KNOWN_TYPES = Object.freeze(['main_frame', 'sub_frame', 'xmlhttprequest', 'beacon', 'ping', 'image', 'script', 'stylesheet', 'font', 'media', 'object', 'other']);
/** Sent by the browser itself, not by the page's purpose. Refusing them costs the user nothing. */
export const BROWSER_REPORTS = Object.freeze(['csp_report']);
export const FLOOR_REASONS = Object.freeze({
  UNKNOWN_SENDER: 'unrecognised-sender',
  UNKNOWN_TYPE: 'unrecognised-kind-of-request',
  REPORT: 'browser-report-refused',
  SOCKET: 'websocket-not-supported',
});
/** Channels no request hook can see, so they are switched off rather than watched. keepalive is switched off only so
 *  those requests arrive as ordinary ones with a page attached; the add-on holds them either way. Sites that find no
 *  beacon or keepalive fall back to an ordinary request, which is held like any other. */
export const CLOSED_PREFS = Object.freeze({
  'beacon.enabled': false, // measured: a beacon sent while its tab closes is never shown to the add-on
  'dom.fetchKeepalive.enabled': false,
  'media.peerconnection.enabled': false,
  'network.webtransport.enabled': false,
});

export function createFloor({ approval, audit, adviser = null, pageOf = async () => null, onRead = () => {}, stats = {}, noteSeen = () => {}, onQuiet = () => {}, onRestart = () => {}, log = () => {}, passTtlMs = 15000, quietMs = 30000, now = () => Date.now() }) {
  const key = randomUUID();
  const users = new Map();   // cookie store -> userId
  const proofs = new Map();  // nonce -> { userId, seen }
  const passes = [];         // { userId, method, url, keys, until }
  let boot = null; let broken = false; const retired = new Set(); // the add-on's start number in this browser
  let server = null; let dir = null; let origin = null; let lastBeat = 0; let watch = null;
  Object.assign(stats, { floorAsked: 0, floorRefused: 0, floorAllowed: 0, adviserAllowed: 0 });

  const leavePass = (userId, method, url, key) => passes.push({ userId, method, url, key, until: now() + passTtlMs });
  /** Requests approved here, by the browser's own request number. Once the route layer lets one go, the browser sends
   *  it round again internally; that is the same request, not a new one, so it is not asked about twice. A step sent
   *  back by the SITE is different: the add-on marks it (q.bounced) and it is always asked about. */
  const approved = new Map();
  const sameAgain = (q, method, url, key) => {
    const a = approved.get(q.id); if (!a) return false;
    approved.delete(q.id);
    return !q.bounced && a.method === method && a.url === url && a.key === key && a.store === q.store && a.until > now();
  };
  const takePass = ({ userId, method, url, keys }) => {
    const t = now();
    for (let i = passes.length - 1; i >= 0; i--) if (passes[i].until < t) passes.splice(i, 1);
    const i = passes.findIndex((p) => p.userId === String(userId) && p.method === normalizeMethod(method) && p.url === url && keys.includes(p.key));
    return i < 0 ? false : Boolean(passes.splice(i, 1));
  };

  /** False if this message comes from an add-on that is not the one this browser started with. */
  function sameAddon(id) {
    if (broken || retired.has(id)) return false;
    if (!id || id === boot) return true;
    if (boot === null) { boot = id; return true; }
    broken = true;
    log('error', 'the browser restarted the egress hold, so held requests may have got out; refusing everything', { sessions: users.size });
    onRestart([...new Set(users.values())]);
    return false;
  }
  /** Called just before a browser is launched: the next add-on to speak is the one to trust. */
  function newBrowser() { if (boot) retired.add(boot); boot = null; broken = false; }

  async function answer(q) {
    const method = normalizeMethod(q.method); const url = String(q.url ?? '');
    if (url.startsWith(`${origin}/proof/`)) {                       // our own test shot: learn who this browser session is, then refuse it
      const p = proofs.get(url.slice(url.lastIndexOf('/') + 1));
      if (p && q.store) { users.set(q.store, p.userId); p.seen = true; }
      noteSeen({ method, url });
      return false;
    }
    const userId = users.get(q.store) ?? null;
    const body = q.body ?? { kind: 'unreadable' };
    const bodyKey = body.kind === 'raw' ? `raw:${body.sha}` : body.kind === 'form' ? formKey(body.form) : body.kind;

    if (userId !== null && q.id && sameAgain(q, method, url, bodyKey)) return true;

    let query = ''; try { query = new URL(url).search; } catch { /* described as unreadable below */ }
    const facts = describeBody({ text: body.text, form: body.form, query });
    if (body.kind === 'unreadable' || (body.kind === 'raw' && body.text === null)) facts.readable = false;
    const row = {
      method, url, userId, sessionKey: userId, tabId: null, resourceType: q.type, isNavigation: q.type === 'main_frame',
      fingerprint: { bytes: body.bytes ?? 0, digest: body.sha ? body.sha.slice(0, 16) : body.kind === 'form' ? bodyKey.slice(5, 21) : null },
      transport: q.socket ? 'websocket' : 'http', layer: 'browser-wide', fields: facts.fields, card: facts.card, unreadable: !facts.readable,
      heldBecause: q.why ?? (q.from ? 'later-step-of-a-redirect' : 'sends-data'), redirectedFrom: q.from ? plainUrl(q.from) : null,
    };
    // Told at the moment of answering, not of asking: a person may take longer than the redirect watcher waits.
    const allow = (reason, extra = {}) => { noteSeen({ method, url }); stats.floorAllowed += 1; audit.record({ ...row, decision: 'allowed', reason, ...extra }); if (!q.why) leavePass(userId, method, url, bodyKey); if (q.id) { if (approved.size > 500) approved.clear(); approved.set(q.id, { method, url, key: bodyKey, store: q.store, until: now() + passTtlMs }); } return true; };
    const refuse = (reason, extra = {}) => { noteSeen({ method, url }); stats.floorRefused += 1; audit.record({ ...row, decision: 'refused', reason, ...extra }); return false; };
    if (q.socket) return refuse(FLOOR_REASONS.SOCKET);
    if (BROWSER_REPORTS.includes(q.type)) return refuse(FLOOR_REASONS.REPORT);
    if (!KNOWN_TYPES.includes(q.type)) return refuse(FLOOR_REASONS.UNKNOWN_TYPE);
    if (userId === null) return refuse(FLOOR_REASONS.UNKNOWN_SENDER);

    // A guarded read is presented as a held request even though its method is a read.
    const ruling = decide({ ...row, method: q.why ? `${method}*` : method }, { grants: approval.listGrants(userId).map((g) => (q.why ? { ...g, method: `${g.method}*` } : g)) });
    if (ruling.action === 'allow') return allow(ruling.reason, { approvalId: ruling.grant?.approvalId, grantedScope: ruling.grant?.scope });

    const t0 = now();
    const page = q.tab >= 0 ? await pageOf({ userId, address: q.page }).catch(() => null) : null;
    row.tabId = page?.tabId ?? null;
    if (adviser && !q.why && !q.from) {                             // rules first: the adviser never hears about a guarded read or a redirect
      row.adviser = await adviser.sort({ ...row, words: page?.words ?? '', title: page?.title ?? '' }).catch(() => ({ background: false, why: 'adviser-did-not-answer' }));
      if (row.adviser.background === true) { stats.adviserAllowed += 1; return allow(REASONS.ADVISER_BACKGROUND, { waitedMs: now() - t0 }); }
    }
    stats.floorAsked += 1;
    if (!approval.available()) return refuse(REASONS.APPROVAL_UNAVAILABLE);
    let out;
    try { out = await approval.ask(row, { timeoutMs: Math.max(1000, approval.timeoutMs - (now() - t0)) }); } catch { return refuse(REASONS.APPROVAL_ERRORED, { waitedMs: now() - t0 }); }
    if (!out?.allowed) return refuse(out?.reason ?? REASONS.APPROVAL_ERRORED, { waitedMs: now() - t0 });
    return allow(out.reason, { approvalId: out.approvalId, grantedScope: out.grant?.scope, waitedMs: now() - t0 });
  }

  async function start() {
    server = http.createServer((req, res) => {
      const chunks = []; let size = 0;
      const end = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      req.on('data', (c) => { size += c.length; if (size <= 8e6) chunks.push(c); });
      req.on('end', async () => {
        if (req.url.startsWith('/proof/')) { const p = proofs.get(req.url.slice(7)); if (p) p.landed = true; return end(200, {}); }
        if (req.headers['x-hold-key'] !== key || size > 8e6) return end(403, { allow: false });
        let said; try { said = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return end(400, { allow: false }); }
        if (!sameAddon(said.boot)) return end(200, { allow: false });
        lastBeat = now();
        if (req.url === '/hold/beat') return end(200, {});
        if (req.url === '/hold/note') {
          try { const n = said; if (!n.url.startsWith(origin)) onRead({ at: now(), method: n.method, url: n.url, decision: 'let-through', reason: 'read', resourceType: n.type, userId: users.get(n.store) ?? null, redirectedFrom: n.from ? plainUrl(n.from) : null }); } catch { /* a lost note changes nothing */ }
          return end(200, {});
        }
        try { return end(200, { allow: (await answer(said)) === true && !broken }); } catch (err) {
          log('error', 'egress hold failed on a request, refusing', { error: err?.message });
          return end(200, { allow: false });
        }
      });
    });
    server.requestTimeout = 0;
    await new Promise((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok); });
    server.unref();
    origin = `http://127.0.0.1:${server.address().port}`;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egress-hold-'));
    for (const f of ['manifest.json', 'rules.js', 'hold.js']) fs.copyFileSync(path.join(ADDON, f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, 'config.js'), `const HOLD = ${JSON.stringify({ url: origin, key })};\n`, { mode: 0o600 });
    return dir;
  }

  /** Fire a real request from this session that nothing is allowed to answer, and see that it was caught. */
  async function prove(context, { userId, timeoutMs = 15000 }) {
    const until = now() + timeoutMs; const id = String(userId); let page = null;
    try {
      page = await context.newPage();
      while (now() < until && !broken) {
        const nonce = randomUUID(); const p = { userId: id, seen: false, landed: false }; proofs.set(nonce, p);
        await page.evaluate((u) => { fetch(u, { method: 'POST', mode: 'no-cors', body: 'proof' }).catch(() => {}); }, `${origin}/proof/${nonce}`);
        for (let i = 0; i < 30 && !p.seen && !p.landed; i++) await new Promise((r) => setTimeout(r, 50));
        await new Promise((r) => setTimeout(r, 50));
        proofs.delete(nonce);
        if (p.seen && !p.landed) return !broken;
      }
    } catch (err) {
      log('error', 'egress hold could not be proved', { userId: id, error: err?.message });
    } finally { await page?.close().catch(() => {}); }
    return false;
  }

  function watchQuiet() {
    let missed = 0;
    watch = setInterval(() => {                                   // three looks in a row, so a sleeping laptop is not mistaken for a dead add-on
      missed = users.size && now() - lastBeat > quietMs ? missed + 1 : 0;
      if (missed >= 3) { missed = 0; log('error', 'egress hold has gone quiet', {}); onQuiet([...new Set(users.values())]); }
    }, 5000);
    watch.unref?.();
  }

  return {
    start, prove, answer, watchQuiet, takePass, newBrowser,
    isProof: (url) => origin !== null && String(url).startsWith(`${origin}/proof/`),
    forget: (userId) => { for (const [s, u] of users) if (u === String(userId)) users.delete(s); },
    status: () => ({ running: server !== null && !broken, restarted: broken, sessions: users.size, addonLastHeard: lastBeat || null }),
    stop: () => { clearInterval(watch); server?.close(); server = null; if (dir) fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
