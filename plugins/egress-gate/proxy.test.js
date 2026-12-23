/** The Chrome hold's proxy on its own, without a browser. Every site here is a pretend one on this machine. */
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { createHoldingProxy, kindOf, readBody } from './lib/proxy.js';
import { makeProxyKey } from './lib/proxykey.js';

const listen = (s) => new Promise((r) => { s.listen(0, '127.0.0.1', () => r(s.address().port)); });
let shut = []; let asked; let say; let got;
beforeEach(() => { shut = []; asked = []; say = () => true; got = []; });
afterEach(() => { for (const f of shut) f(); });
const site = async (opts, answer = (_q, r) => r.end('hello')) => {
  const on = (q, r) => { const b = []; q.on('data', (c) => b.push(c)); q.on('end', () => { got.push({ method: q.method, url: q.url, body: Buffer.concat(b), headers: q.headers }); answer(q, r); }); };
  const s = opts ? https.createServer(opts, on) : http.createServer(on); shut.push(() => { s.closeAllConnections(); s.close(); }); return listen(s);
};
const proxy = async (extra = {}) => { const p = createHoldingProxy({ ask: async (q) => { asked.push(q); return say(q); }, ...extra }); shut.push(() => p.stop()); return { p, port: (await p.session('sam')).port }; };
/** Speak to the proxy as Chrome does: whole address for http, a tunnel for https. */
const viaHttp = (port, url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => { const q = http.request({ port, host: '127.0.0.1', method, path: url, headers: { host: new URL(url).host, ...headers } }, (r) => { const b = []; r.on('data', (c) => b.push(c)); r.on('end', () => ok({ status: r.statusCode, text: Buffer.concat(b).toString(), headers: r.headers })); }); q.on('error', bad); q.end(body); });
const viaTls = (port, host, target, { method = 'GET', body = '' } = {}) => new Promise((ok, bad) => {
  const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT ${host}:${target} HTTP/1.1\r\nHost: ${host}:${target}\r\n\r\n`));
  s.once('data', () => { const t = tls.connect({ socket: s, servername: host, rejectUnauthorized: false }, () => t.write(`${method} /p HTTP/1.1\r\nHost: ${host}:${target}\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n${body}`)); let all = ''; t.on('data', (c) => { all += c; }); t.on('end', () => ok(all)); t.on('error', bad); }); s.on('error', bad);
});

describe('holding', () => {
  test('nothing reaches the site while the question is open, and a no is a real answer', async () => {
    const to = await site(); const { port } = await proxy(); let answer; say = () => new Promise((r) => { answer = r; });
    const going = viaHttp(port, `http://127.0.0.1:${to}/pay`, { method: 'POST', body: 'a=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    while (!answer) await new Promise((r) => setTimeout(r, 5)); await new Promise((r) => setTimeout(r, 100)); expect(got).toEqual([]);
    answer(false); expect((await going).status).toBe(403); expect(got).toEqual([]); expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ method: 'POST', body: { kind: 'form', form: { a: ['1'] } } });
  });
  test('only true is a yes: an error, a "yes" or nothing at all refuses', async () => {
    const to = await site(); const { port } = await proxy();
    for (const s of [() => { throw new Error('x'); }, () => 'yes', () => undefined, () => 1]) { say = s; expect((await viaHttp(port, `http://127.0.0.1:${to}/`, { method: 'POST', body: 'x' })).status).toBe(403); }
    expect(got).toEqual([]);
  });
  test('an approved body arrives exactly as sent, and the proxy leaves no headers of its own', async () => {
    const to = await site(); const { port } = await proxy(); const body = Buffer.from(Array.from({ length: 200000 }, (_, i) => i % 256));
    expect((await viaHttp(port, `http://127.0.0.1:${to}/up?a=1`, { method: 'PUT', body, headers: { 'proxy-connection': 'keep-alive' } })).text).toBe('hello');
    expect(got[0].body.equals(body)).toBe(true); expect(got[0].url).toBe('/up?a=1'); expect(got[0].headers['proxy-connection']).toBeUndefined();
  });
  test('each step of a redirect is a new question that says where it came from', async () => {
    const to = await site(null, (q, r) => (q.url === '/one' ? r.writeHead(307, { location: '/two' }).end() : r.end('done'))); const { port } = await proxy(); const u = `http://127.0.0.1:${to}`;
    await viaHttp(port, `${u}/one`, { method: 'POST', body: 'x' }); await viaHttp(port, `${u}/two`, { method: 'POST', body: 'x' });
    expect(asked[1]).toMatchObject({ from: `${u}/one`, bounced: true, id: asked[0].id }); expect(asked[0].from).toBe(null);
  });
  test("Chrome's own errands are nobody's session: refused without a question", async () => {
    const to = await site(); const { p } = await proxy(); const { proxy: own } = await p.launchOptions();
    expect((await viaHttp(Number(new URL(own.server).port), `http://127.0.0.1:${to}/`)).status).toBe(403);
    const s = await p.session('sam'); expect((await viaHttp(s.port, `http://127.0.0.1:${to}/forms`, { headers: { 'sec-fetch-site': 'none', 'sec-fetch-dest': 'empty' } })).status).toBe(403); // the same, sent from inside a session
    expect(got).toEqual([]); expect(asked).toEqual([]);
  });
  test('after a session ends its way out is shut, even for a yes that comes late', async () => {
    const to = await site(); const { p, port } = await proxy(); let answer; say = () => new Promise((r) => { answer = r; });
    const going = viaHttp(port, `http://127.0.0.1:${to}/`, { method: 'POST', body: 'x' }).catch(() => 'gone'); while (!answer) await new Promise((r) => setTimeout(r, 5));
    p.forget('sam'); answer(true); expect(await going).toBe('gone'); await new Promise((r) => setTimeout(r, 50)); expect(got).toEqual([]);
    await expect(viaHttp(port, `http://127.0.0.1:${to}/`)).rejects.toThrow();
  });
  test('it cannot be sent round in a circle through itself', async () => {
    const { port } = await proxy(); for (const h of ['127.0.0.1', 'localhost', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]']) { asked = []; say = () => asked.length < 20; expect((await viaHttp(port, `http://${h}:${port}/`)).status).toBeGreaterThanOrEqual(400); expect(asked).toHaveLength(1); }
  });
  test('a card number used as a sign-in name is held: a page writes it as http://card@site, and only the header shows it', async () => {
    const to = await site(); const { port } = await proxy(); const basic = (name) => ({ headers: { authorization: `Basic ${Buffer.from(`${name}:pw`).toString('base64')}` } });
    await viaHttp(port, `http://127.0.0.1:${to}/`, basic('4242424242424242')); await viaHttp(port, `http://127.0.0.1:${to}/`, basic('sam'));
    expect(asked.map((q) => q.why)).toEqual(['card-number-in-headers', null]);
  });
  test('long addresses and cookies are asked about and sent like any other, in both directions', async () => {
    const got = []; const big = 'a'.repeat(40000); const srv = http.createServer({ maxHeaderSize: 1024 * 1024 }, (q, r) => { got.push(q.url.length + (q.headers.cookie ?? '').length); r.writeHead(200, { 'x-big': big }); r.end('ok'); }); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const { port } = await proxy(); const u = `http://127.0.0.1:${srv.address().port}/`;
    const fetchBig = (url, headers) => new Promise((ok, bad) => { http.get({ port, host: '127.0.0.1', path: url, headers: { host: new URL(url).host, ...headers }, maxHeaderSize: 1024 * 1024 }, (r) => { r.resume(); r.on('end', () => ok([r.statusCode, r.headers['x-big']?.length])); }).on('error', bad); });
    try { expect(await fetchBig(`${u}?q=${big}`, {})).toEqual([200, 40000]); expect(await fetchBig(u, { cookie: `c=${big}` })).toEqual([200, 40000]); expect(got.every((n) => n > 40000)).toBe(true); } finally { srv.close(); srv.closeAllConnections(); }
  });
  test("a card in a header is asked about; the site's own cookies and tags, and a page's address going back to its site, are not", async () => {
    const to = await site(); const { port } = await proxy(); const u = `http://127.0.0.1:${to}/`; const C = '4242424242424242';
    for (const name of ['accept', 'accept-language', 'if-none-match', 'if-modified-since', 'range', 'user-agent']) { asked = []; await viaHttp(port, u, { headers: { [name]: C } }); expect([name, asked[0].why]).toEqual([name, 'card-number-in-headers']); }
    asked = []; await viaHttp(port, u, { method: 'POST', body: 'x=1', headers: { 'x-data': C } }); expect(asked[0]).toMatchObject({ card: true, why: 'card-number-in-headers' });
    for (const headers of [{ 'x-data': C }, { [`x-${C}`]: '1' }, { referer: `http://other.test/z?x=${C}` }, { authorization: `Bearer ${C}` }]) { asked = []; await viaHttp(port, u, { headers }); expect(asked[0].why).toBe('card-number-in-headers'); }
    for (const headers of [{ 'x-data': '4242424242424241' }, { cookie: `id=${C}` }, { 'if-none-match': '"5f1a-60c2b"', accept: 'text/html,application/xml;q=0.9,*/*;q=0.8', 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36' }, { referer: `${u}z?x=${C}` }]) { asked = []; await viaHttp(port, u, { headers }); expect(asked[0].why).toBe(null); }
  });
  test('web sockets and made-up methods never get through', async () => {
    const to = await site(); const { port } = await proxy(); say = (q) => !q.socket;
    const raw = (text) => new Promise((ok) => { const s = net.connect(port, '127.0.0.1', () => s.write(text)); let all = ''; s.on('data', (c) => { all += c; }); s.on('close', () => ok(all)); });
    expect(await raw(`GET http://127.0.0.1:${to}/ws HTTP/1.1\r\nHost: 127.0.0.1:${to}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`)).toMatch(/^HTTP\/1.1 403/);
    expect(await raw(`FROB http://127.0.0.1:${to}/x HTTP/1.1\r\nHost: 127.0.0.1:${to}\r\n\r\n`)).toMatch(/ 403 /); expect(got).toEqual([]); expect(asked.map((q) => q.method)).toEqual(['GET', 'FROB']);
  });
});

describe('certificates: the checks Chrome would have made', () => {
  test('a proper certificate works; the wrong name, an expired one and an unknown issuer do not, and nothing is sent', async () => {
    const good = makeProxyKey({ host: 'localhost' }); const other = makeProxyKey({ host: 'shop.test' }); const old = makeProxyKey({ host: 'localhost', now: Date.now() - 90 * 864e5 }); const stranger = makeProxyKey({ host: 'localhost' });
    const ports = []; for (const k of [good, other, old, stranger]) ports.push(await site({ key: k.key, cert: k.cert }));
    const { port } = await proxy({ ca: [good.cert, other.cert, old.cert] }); const post = { method: 'POST', body: 'secret' };
    expect(await viaTls(port, 'localhost', ports[0], post)).toMatch(/^HTTP\/1.1 200[\s\S]*hello/); expect(got).toHaveLength(1);
    for (const [i, why] of [[1, 'ALTNAME'], [2, 'EXPIRED'], [3, 'SELF_SIGNED']]) { const said = await viaTls(port, 'localhost', ports[i], post); expect(said).toMatch(/^HTTP\/1.1 502/); expect(said).toContain('not valid'); expect(said).toContain(why); }
    expect(got).toHaveLength(1);
  });
  test('the usual "ignore certificates" switch does not loosen it', async () => {
    const bad = makeProxyKey({ host: 'localhost' }); const to = await site({ key: bad.key, cert: bad.cert }); const { port } = await proxy(); const was = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; try { expect(await viaTls(port, 'localhost', to)).toMatch(/^HTTP\/1.1 502/); } finally { if (was === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = was; }
    expect(got).toEqual([]);
  });
});

test('what kind of request, and what it carries', async () => {
  expect(kindOf({ 'sec-fetch-dest': 'document' })).toBe('main_frame'); expect(kindOf({ 'upgrade-insecure-requests': '1' })).toBe('main_frame'); expect(kindOf({})).toBe('other');
  expect(kindOf({ 'content-type': 'application/reports+json' })).toBe('csp_report'); expect(kindOf({ 'sec-fetch-dest': 'something-new' })).toBe('other');
  expect(await readBody(Buffer.alloc(0))).toEqual({ kind: 'none' }); expect(await readBody(Buffer.from('{"fee":1}'), 'application/json')).toMatchObject({ kind: 'raw', text: '{"fee":1}' });
  expect(await readBody(Buffer.from('--b\r\nContent-Disposition: form-data; name="card"\r\n\r\n4242\r\n--b--\r\n'), 'multipart/form-data; boundary=b')).toMatchObject({ kind: 'form', form: { card: ['4242'] } });
  expect(await readBody(Buffer.from('nonsense'), 'multipart/form-data; boundary=b')).toMatchObject({ kind: 'raw' });
});
