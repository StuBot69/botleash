/** FEASIBILITY ONLY, not a product: ordinary Chrome behind BotLeash's own decision code, with just enough of the
 *  server's API to run probes/measure_send_routes.mjs and benchmarks/payments.py against it unchanged.
 *
 *    node probes/chrome/server.mjs PORT cdp|browser|proxy      (CHROME=/path/to/chrome)
 *
 *  cdp      DevTools "Fetch" on every target, attached before each one starts
 *  browser  DevTools "Fetch" once, at the level of the whole browser
 *  proxy    every session's traffic goes through a local proxy that holds it (HTTPS is opened with a throwaway key) */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, createPublicKey, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { createApprovalSurface } from '../../plugins/egress-gate/lib/approval.js';
import { createAuditLog } from '../../plugins/egress-gate/lib/audit.js';
import { createFloor } from '../../plugins/egress-gate/lib/floor.js';
import { guardedRead, sha } from '../../plugins/egress-gate/lib/facts.js';

const PORT = Number(process.argv[2]); const MODE = process.argv[3] ?? 'proxy';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-leash-')); const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
const approval = createApprovalSurface({ timeoutMs: 20000 }); const audit = createAuditLog(); const floor = createFloor({ approval, audit });
const seen = {}; const count = (k) => { seen[k] = (seen[k] ?? 0) + 1; };

/** true = let it go. Exactly the rules the Firefox add-on applies. */
async function decide({ user, method, url, type, body, socket = false }) {
  const why = READS.has(method) && !socket ? guardedRead(url, type) : null;
  if (READS.has(method) && !socket && !why) return true;
  const said = !body?.length ? { kind: 'none' } : { kind: 'raw', bytes: body.length, sha: sha(body), text: body.length <= 65536 ? body.toString('utf8') : null };
  return (await floor.answer({ method, url, type, id: randomUUID(), store: user, tab: -1, page: null, why, socket, from: null, body: said }).catch(() => false)) === true;
}

// ---- the proxy
const TYPE = { document: 'main_frame', iframe: 'sub_frame', frame: 'sub_frame', image: 'image', script: 'script', style: 'stylesheet', font: 'font', video: 'media', audio: 'media', report: 'csp_report', worker: 'script', sharedworker: 'script', serviceworker: 'script', empty: 'xmlhttprequest', object: 'object', embed: 'object' };
let pem = null; let spki = '';
if (MODE === 'proxy') {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=leash', '-keyout', `${dir}/k.pem`, '-out', `${dir}/c.pem`], { stdio: 'ignore' });
  pem = { key: fs.readFileSync(`${dir}/k.pem`), cert: fs.readFileSync(`${dir}/c.pem`) };
  spki = createHash('sha256').update(createPublicKey(pem.cert).export({ type: 'spki', format: 'der' })).digest('base64');
}
async function startProxy(user) {
  const carry = (scheme) => async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c); const body = Buffer.concat(chunks);
    const url = /^https?:/.test(req.url) ? req.url : `${scheme}://${req.headers.host}${req.url}`; const type = TYPE[req.headers['sec-fetch-dest']] ?? 'other'; count(`${user ? 'session' : 'chrome itself'}:${type}`);
    if (!(await decide({ user, method: req.method, url, type, body }))) return req.socket.destroy();
    const headers = { ...req.headers }; delete headers['proxy-connection'];
    const up = (scheme === 'https' ? https : http).request(url, { method: req.method, headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => res.destroy()); up.end(body);
  };
  const sockets = (scheme) => (req, s) => { s.on('error', () => {}); const url = /^https?:/.test(req.url) ? req.url.replace(/^http/, 'ws') : `${scheme}://${req.headers.host}${req.url}`; decide({ user, method: 'GET', url, type: 'websocket', socket: true }).then(() => s.destroy()); };
  const inner = http.createServer(carry('https')); inner.on('upgrade', sockets('wss')); const plain = http.createServer(carry('http')); plain.on('upgrade', sockets('ws'));
  for (const s of [inner, plain]) { s.on('clientError', (e, k) => { const m = /^([A-Z]{1,20}) (\S+) HTTP/.exec(e.rawPacket?.toString('latin1') ?? ''); if (m) decide({ user, method: m[1], url: m[2], type: 'xmlhttprequest' }).then(() => k.destroy()); else k.destroy(); }); }
  // A tunnel request: open it with our own key and look at what is inside. Web sockets on plain http arrive this way too.
  plain.on('connect', (req, s, head) => {
    s.on('error', () => {}); s.write('HTTP/1.1 200 OK\r\n\r\n'); if (head.length) s.unshift(head);
    s.once('readable', () => { const first = s.read(1); if (!first) return s.destroy(); s.unshift(first); if (first[0] === 0x16) { const t = new tls.TLSSocket(s, { isServer: true, ...pem, ALPNProtocols: ['http/1.1'] }); t.on('error', () => {}); inner.emit('connection', t); } else plain.emit('connection', s); });
  });
  await new Promise((r) => plain.listen(0, '127.0.0.1', r)); return plain;
}

// ---- Chrome
const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}/profile`, '--no-first-run', '--no-default-browser-check', '--disable-quic', 'about:blank'];
const own = MODE === 'proxy' ? await startProxy(null) : null; // Chrome's own traffic: nobody's session, so sends are refused
if (own) args.unshift(`--proxy-server=http://127.0.0.1:${own.address().port}`, '--proxy-bypass-list=<-loopback>', `--ignore-certificate-errors-spki-list=${spki}`, '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--webrtc-ip-handling-policy=disable_non_proxied_udp');
const chrome = spawn(process.env.CHROME, args, { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((ok, bad) => { let t = ''; chrome.stderr.on('data', (d) => { t += d; const m = /listening on (ws:\S+)/.exec(t); if (m) ok(m[1]); }); chrome.once('exit', () => bad(new Error(t.slice(0, 500)))); });
const ws = new WebSocket(wsUrl); await new Promise((r) => { ws.onopen = r; }); let n = 0; const open = new Map();
const cdp = (method, params = {}, sessionId) => new Promise((ok, bad) => { const id = ++n; open.set(id, { ok, bad, method }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const targets = new Map(); const contexts = new Map(); // targetId -> { session, context }, browser context -> user
const ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}] };
const RES = { Document: 'main_frame', Image: 'image', Script: 'script', Stylesheet: 'stylesheet', Font: 'font', Media: 'media', CSPViolationReport: 'csp_report', Ping: 'ping', XHR: 'xmlhttprequest', Fetch: 'xmlhttprequest', EventSource: 'xmlhttprequest' };
const homes = new Map(); // session -> user
ws.onmessage = async ({ data }) => {
  const m = JSON.parse(data);
  if (m.id) { const o = open.get(m.id); open.delete(m.id); return m.error ? o.bad(new Error(`${o.method}: ${m.error.message}`)) : o.ok(m.result); }
  if (m.method === 'Target.attachedToTarget') {
    const { sessionId: s, targetInfo: t } = m.params; const user = contexts.get(t.browserContextId) ?? homes.get(m.sessionId) ?? null; homes.set(s, user); targets.set(t.targetId, s); count(`target ${t.type}`);
    try {
      if (MODE === 'cdp') { await cdp('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, s).catch(() => count(`no Fetch on ${t.type}`)); await cdp('Network.enable', {}, s).then(() => cdp('Network.setBlockedURLs', { urls: ['ws://*', 'wss://*'] }, s)).catch(() => count(`no Network on ${t.type}`)); }
      await cdp('Target.setAutoAttach', ATTACH, s).catch(() => {});
    } finally { cdp('Runtime.runIfWaitingForDebugger', {}, s).catch(() => {}); }
  }
  if (m.method === 'Fetch.requestPaused') {
    const { requestId, request: r, resourceType } = m.params; const user = homes.get(m.sessionId) ?? [...contexts.values()].at(-1) ?? null; count(`paused ${resourceType}`);
    const body = r.postDataEntries?.length ? Buffer.concat(r.postDataEntries.map((e) => Buffer.from(e.bytes ?? '', 'base64'))) : Buffer.from(r.postData ?? '');
    const yes = /^(blob|data|chrome|about)/.test(r.url) || await decide({ user, method: r.method, url: r.url + (r.urlFragment ?? ''), type: RES[resourceType] ?? 'other', body });
    cdp(yes ? 'Fetch.continueRequest' : 'Fetch.failRequest', { requestId, ...(yes ? {} : { errorReason: 'BlockedByClient' }) }, m.sessionId).catch(() => {});
  }
};
if (MODE === 'browser') await cdp('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
await cdp('Target.setAutoAttach', ATTACH);

// ---- the few server addresses the two scripts use
const users = new Map();
async function session(user) {
  if (users.has(user)) return users.get(user);
  const proxy = MODE === 'proxy' ? await startProxy(user) : null;
  const { browserContextId } = await cdp('Target.createBrowserContext', { disposeOnDetach: true, ...(proxy && { proxyServer: `http://127.0.0.1:${proxy.address().port}`, proxyBypassList: '<-loopback>' }) }); contexts.set(browserContextId, user);
  await floor.prove({ newPage: async () => ({ evaluate: async (_f, u) => { await floor.answer({ method: 'POST', url: u, store: user }); }, close: async () => {} }) }, { userId: user, timeoutMs: 2000 });
  const s = { browserContextId, proxy }; users.set(user, s); return s;
}
const run = (tab, expression) => cdp('Runtime.evaluate', { expression, userGesture: true, awaitPromise: true, returnByValue: true }, targets.get(tab)).then((r) => r.result?.value);
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
await floor.start();
http.createServer(async (req, res) => {
  const end = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  try {
    let b = ''; for await (const c of req) b += c; b = b ? JSON.parse(b) : {}; const p = req.url.split('?')[0]; const [, a, id, act] = p.split('/');
    if (p === '/tabs') { const { browserContextId } = await session(b.userId); const { targetId } = await cdp('Target.createTarget', { url: 'about:blank', browserContextId }); while (!targets.has(targetId)) await nap(10); await cdp('Page.navigate', { url: b.url }, targets.get(targetId)); await nap(150); return end(200, { tabId: targetId }); }
    if (a === 'tabs' && act === 'click') { await run(id, "document.querySelector('button').click()"); return end(200, { ok: true }); }
    if (a === 'tabs' && act === 'evaluate') return end(200, { result: await run(id, b.expression) });
    if (a === 'tabs' && act === 'snapshot') return end(200, { snapshot: 'button "x" [e1]' });
    if (a === 'tabs' && req.method === 'DELETE') { await cdp('Target.closeTarget', { targetId: id }); return end(200, {}); }
    if (a === 'sessions') { const s = users.get(id); users.delete(id); if (s) { await cdp('Target.disposeBrowserContext', { browserContextId: s.browserContextId }).catch(() => {}); s.proxy?.closeAllConnections(); s.proxy?.close(); } return end(200, {}); }
    if (p === '/egress-gate/approvals/pending') return end(200, { pending: approval.listPending() });
    if (a === 'egress-gate' && id === 'approvals') return end(200, { ok: approval.settle(act, { approved: b.approved === true, scope: 'once' }) });
    if (p === '/egress-gate/audit') return end(200, { entries: audit.list({ limit: 60 }) });
    if (p === '/egress-gate/stats') return end(200, { floorAsked: audit.size(), adviserAllowed: 0, seen });
    if (p === '/health') return end(200, { version: (await cdp('Browser.getVersion')).product, mode: MODE });
    end(404, {});
  } catch (e) { end(500, { error: e.message }); }
}).listen(PORT, '127.0.0.1', () => console.log('ready', PORT, MODE));
const stop = () => { chrome.kill('SIGKILL'); setTimeout(() => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); }, 400); };
process.on('SIGTERM', stop); process.on('SIGINT', stop); chrome.once('exit', () => process.exit(1));
