/**
 * THE HOLD FOR CHROME.
 *
 * Chrome lets no add-on wait for a person, and its DevTools never show web sockets or a goodbye sent as a tab closes
 * (measured: probes/chrome/README.md). So on Chrome every session's traffic goes through a small proxy on this machine
 * instead. It opens each request, asks floor.answer() the same question the Firefox add-on asks, and only then connects
 * to the site. If this process dies, Chrome has no way out at all.
 *
 * Because it opens HTTPS, it must do the certificate checks Chrome would have done: a site whose certificate is
 * expired, self-signed or for another name is refused, whatever the environment says. It does not check revocation.
 *
 * A refusal is a real 403, not a dropped connection: Chrome quietly retries dropped connections, which asked the person
 * the same question twice.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { randomUUID } from 'node:crypto';
import { cardInHeaders, guardedRead, sha } from './facts.js';
import { makeProxyKey } from './proxykey.js';

/** Names only this proxy's Chrome can resolve; everything else resolves to nothing, so nothing can go round us. */
export const PROXY_NAME = 'botleash-proxy.invalid';
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
const MAX_BODY = 64 * 1024 * 1024;
const ROOMY = { maxHeaderSize: 1024 * 1024 }; // Node stops at 16 KB, which long addresses and cookies can pass
const TYPE = Object.freeze({ document: 'main_frame', iframe: 'sub_frame', frame: 'sub_frame', fencedframe: 'sub_frame', image: 'image', script: 'script', worker: 'script', sharedworker: 'script', serviceworker: 'script', audioworklet: 'script', paintworklet: 'script', style: 'stylesheet', font: 'font', video: 'media', audio: 'media', track: 'media', object: 'object', embed: 'object', report: 'csp_report', empty: 'xmlhttprequest' });
const HOP = new Set(['connection', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'alt-svc']);
const LOOPBACK = /^(127\.|::1$|::ffff:(127\.|7f[0-9a-f]{2}:|0:0$|0\.0\.0\.0$)|0\.0\.0\.0$|::$)/; // both ways of writing an old-style address inside a new-style one

/** What kind of request this is. Chrome says so itself and a page cannot forge it, except on plain http, where it says nothing. */
export function kindOf(headers) {
  if (/^application\/(reports\+json|csp-report)/i.test(headers['content-type'] ?? '')) return 'csp_report';
  const said = headers['sec-fetch-dest'];
  if (said) return TYPE[said] ?? 'other';
  return headers['upgrade-insecure-requests'] ? 'main_frame' : 'other';
}

/** Chrome's own errands inside a session, such as asking Google about the forms on a page. No page can send one that looks like this. */
export const isErrand = (headers) => headers['sec-fetch-site'] === 'none' && headers['sec-fetch-dest'] === 'empty';

export async function readBody(buf, contentType = '') {
  if (!buf.length) return { kind: 'none' };
  if (/^(multipart\/form-data|application\/x-www-form-urlencoded)/i.test(contentType)) {
    try {
      const form = {};
      for (const [k, v] of await new Response(buf, { headers: { 'content-type': contentType } }).formData()) (form[k] ??= []).push(typeof v === 'string' ? v : v.name);
      if (Object.keys(form).length) return { kind: 'form', form, bytes: buf.length };
    } catch { /* described as raw below */ }
  }
  return { kind: 'raw', bytes: buf.length, sha: sha(buf), text: buf.length <= 65536 ? buf.toString('utf8') : null };
}

const plainHeaders = (raw) => { const out = []; for (let i = 0; i < raw.length; i += 2) if (!HOP.has(raw[i].toLowerCase())) out.push(raw[i], raw[i + 1]); return out; };

/**
 * ask({ ...the add-on's question }) -> true lets it go; anything else refuses.
 * pageFor(userId, headers) -> the address of the page it came from, if known.
 * ca: extra certificate authorities, for tests only.
 */
export function createHoldingProxy({ ask, noteSeen = () => {}, onRead = () => {}, pageFor = () => null, notable = () => false, canaryHost = null, log = () => {}, ca = undefined, now = () => Date.now() }) {
  const pem = makeProxyKey();
  const ours = new Set();     // our own ports: a page must not be able to send us round in a circle
  const sessions = new Map(); // userId -> session

  async function open(userId) {
    const store = userId === null ? null : `chrome:${randomUUID()}`;
    const agents = { http: new http.Agent({ keepAlive: true }), https: new https.Agent({ keepAlive: true }) };
    const bounced = new Map(); // where the site sent us -> { from, id }, so a redirect's next step is known for what it is
    const live = new Set(); let closed = false;

    const refuse = (res, code, words) => {
      if (res.headersSent || res.destroyed) return res.destroy();
      const text = `BotLeash: ${words}\n`;
      res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store', 'x-botleash': 'refused' });
      return res.end(text);
    };

    async function decide({ method, url, headers = {}, body, type, socket = false }) {
      if (userId === null || closed || isErrand(headers)) return { yes: false }; // Chrome's own errands: updates, reports. Nobody asked for them.
      noteSeen({ method, url });
      const read = READS.has(method) && !socket && (!body || body.kind === 'none'); // a read that carries contents is a send
      const back = bounced.get(url); if (back) bounced.delete(url);
      const step = back && back.until > now() ? back : null;
      const id = step?.id ?? randomUUID();
      const card = cardInHeaders(Object.entries(headers).map(([name, value]) => ({ name, value })), url); // on a send too, so the question says so
      const why = (read ? guardedRead(url, type) : null) ?? (card ? 'card-number-in-headers' : null);
      if (read && !why && notable(url, type)) onRead({ method, url, type, store, from: step?.from ?? null });
      const page = pageFor(userId, headers);
      const yes = (await ask({ method, url, type, id, bounced: Boolean(step), store, tab: page ? 0 : -1, page, why, card, carries: [], socket, from: step?.from ?? null, body }).catch((err) => { log('error', 'the Chrome hold failed on a request, refusing', { error: err?.message }); return false; })) === true;
      return { yes: yes && !closed, id };
    }

    const carry = (scheme) => async (req, res) => {
      res.on('error', () => {}); req.on('error', () => {});
      let url; try { url = new URL(/^https?:\/\//i.test(req.url) ? req.url : `${scheme}://${req.headers.host}${req.url}`); } catch { return refuse(res, 400, 'that address could not be read.'); }
      if (!/^https?:$/.test(url.protocol) || (scheme === 'https' && url.protocol !== 'https:')) return refuse(res, 400, 'that address could not be read.');
      const parts = []; let size = 0;
      try { for await (const c of req) { size += c.length; if (size <= MAX_BODY) parts.push(c); } } catch { return res.destroy(); }
      if (size > MAX_BODY) { log('warn', 'the Chrome hold refused an upload too big to look at', { bytes: size }); return refuse(res, 413, 'this upload is too big to check, so it was not sent.'); }
      const buf = Buffer.concat(parts); const type = kindOf(req.headers);
      const { yes, id } = await decide({ method: req.method, url: url.href, headers: req.headers, type, body: await readBody(buf, req.headers['content-type']) });
      if (!yes) return refuse(res, 403, 'this request was not allowed, so it was not sent.');
      if (res.destroyed) return undefined; // the page gave up while we waited
      if (url.hostname === canaryHost) return refuse(res, 404, 'test page.');
      return send({ req, res, url, buf, id });
    };

    function send({ req, res, url, buf, id, again = false }) {
      const secure = url.protocol === 'https:'; const read = READS.has(req.method) && !buf.length;
      const headers = plainHeaders(req.rawHeaders);
      if (buf.length && !req.headers['content-length']) headers.push('Content-Length', String(buf.length));
      const host = url.hostname.replace(/^\[|\]$/g, ''); const port = Number(url.port) || (secure ? 443 : 80);
      if (ours.has(port) && (LOOPBACK.test(host) || host === 'localhost')) return refuse(res, 403, 'that address is BotLeash itself.');
      const up = (secure ? https : http).request({
        host, port, method: req.method, path: url.pathname + url.search, headers, setHost: false, ...ROOMY,
        // Something being sent never reuses an old connection: if one died, we could not tell whether it had arrived.
        agent: read ? agents[secure ? 'https' : 'http'] : false,
        ...(secure && { rejectUnauthorized: true, checkServerIdentity: tls.checkServerIdentity, minVersion: 'TLSv1.2', servername: net.isIP(host) ? '' : host, ...(ca && { ca }) }),
      });
      up.on('socket', (s) => { if (s.connecting) s.once('lookup', (_e, address) => { if (ours.has(port) && LOOPBACK.test(address ?? '')) up.destroy(new Error('own address')); }); });
      up.on('response', (r) => {
        if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
          try { const to = new URL(r.headers.location, url); to.hash = ''; if (bounced.size > 500) bounced.clear(); bounced.set(to.href, { from: url.href, id, until: now() + 15000 }); } catch { /* Chrome will not follow it either */ }
        }
        res.writeHead(r.statusCode, r.statusMessage, plainHeaders(r.rawHeaders));
        r.on('error', () => res.destroy()); r.on('aborted', () => res.destroy()); r.pipe(res);
      });
      up.on('error', (err) => {
        if (res.headersSent || res.destroyed) return res.destroy();
        if (read && up.reusedSocket && !again && /ECONNRESET|EPIPE/.test(err.code ?? '')) return send({ req, res, url, buf, id, again: true });
        const cert = secure && /CERT|SELF_SIGNED|ISSUER|ALTNAME|UNABLE_TO_VERIFY/.test(err.code ?? '');
        if (cert) log('warn', 'the Chrome hold refused a site with a bad certificate', { host, code: err.code });
        return refuse(res, 502, cert ? `the security certificate for ${host} is not valid (${err.code}), so nothing was sent to it.` : `${host} could not be reached (${err.code ?? 'error'}).`);
      });
      res.on('close', () => { if (!res.writableFinished) up.destroy(); });
      up.end(buf.length ? buf : undefined);
      return undefined;
    }

    const upgrade = (scheme) => async (req, s) => {
      s.on('error', () => {});
      const url = (/^https?:/i.test(req.url) ? req.url : `${scheme === 'https' ? 'https' : 'http'}://${req.headers.host}${req.url}`).replace(/^http/i, 'ws');
      await decide({ method: 'GET', url, headers: req.headers, type: 'websocket', socket: true });
      s.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    };
    // Node cannot parse a made-up method. It is still a request that sends, so it is written down, then refused.
    const garbled = (scheme) => (err, s) => {
      const m = /^([^\s]{1,20}) (\S+) HTTP/.exec(err.rawPacket?.toString('latin1') ?? '');
      const host = /\r\nhost: ?(\S+)/i.exec(err.rawPacket?.toString('latin1') ?? '')?.[1];
      const end = () => { if (s.writable) s.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); else s.destroy(); };
      if (!m) return end();
      return decide({ method: m[1], url: /^https?:/i.test(m[2]) ? m[2] : `${scheme}://${host}${m[2]}`, type: 'xmlhttprequest', body: { kind: 'unreadable' } }).then(end, end);
    };

    const inner = http.createServer(ROOMY, carry('https')); const outer = http.createServer(ROOMY, carry('http'));
    inner.on('upgrade', upgrade('https')).on('clientError', garbled('https'));
    outer.on('upgrade', upgrade('http')).on('clientError', garbled('http'));
    const secureContext = tls.createSecureContext({ key: pem.key, cert: pem.cert });
    // A tunnel. We answer it ourselves and look at what comes through: TLS is opened, plain http is read as it is.
    outer.on('connect', (_req, s, head) => {
      live.add(s); s.on('close', () => live.delete(s)); s.on('error', () => {});
      s.write('HTTP/1.1 200 OK\r\n\r\n'); if (head.length) s.unshift(head);
      s.once('readable', () => {
        const first = s.read(1); if (!first) return s.destroy();
        s.unshift(first);
        if (first[0] !== 0x16) return outer.emit('connection', s);
        const t = new tls.TLSSocket(s, { isServer: true, secureContext, ALPNProtocols: ['http/1.1'] });
        t.on('error', () => s.destroy()); return inner.emit('connection', t);
      });
    });
    for (const srv of [inner, outer]) { srv.requestTimeout = 0; srv.keepAliveTimeout = 60000; }
    outer.on('connection', (s) => { live.add(s); s.on('close', () => live.delete(s)); });
    await new Promise((ok, bad) => { outer.once('error', bad); outer.listen(0, '127.0.0.1', ok); });
    outer.unref(); const { port } = outer.address(); ours.add(port);
    return {
      store, port, server: `http://${PROXY_NAME}:${port}`,
      close() { closed = true; ours.delete(port); outer.close(); for (const s of live) s.destroy(); agents.http.destroy(); agents.https.destroy(); },
    };
  }

  let own = null;
  return {
    /** Everything Chrome needs at launch. The resolver rule is the second lock: a request that somehow skipped the proxy has no address to go to. */
    async launchOptions() {
      own ??= await open(null);
      return {
        proxy: { server: own.server },
        args: [
          `--ignore-certificate-errors-spki-list=${pem.fingerprint}`,
          `--host-resolver-rules=MAP ${PROXY_NAME} 127.0.0.1, MAP * ~NOTFOUND`,
          '--disable-quic', '--dns-prefetch-disable',
          '--webrtc-ip-handling-policy=disable_non_proxied_udp', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        ],
      };
    },
    async session(userId) { const id = String(userId); sessions.get(id)?.close(); const s = await open(id); sessions.set(id, s); return s; },
    forget(userId) { const id = String(userId); sessions.get(id)?.close(); sessions.delete(id); },
    stop() { for (const s of sessions.values()) s.close(); sessions.clear(); own?.close(); own = null; },
    status: () => ({ sessions: sessions.size, fingerprint: pem.fingerprint }),
  };
}
