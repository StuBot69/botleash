// The public side. Visitors reach this and nothing else: the shop and both browsers listen on this machine only.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { isIPv6 } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WAYS } from './ways.mjs';
import { startShop } from './shop.mjs';
import { createBrowser } from './browser.mjs';
import { createRuns } from './runs.mjs';
import { createBook } from './book.mjs';
import { JOBS, jobById } from './jobs.mjs';
import { createMeter } from './meter.mjs';
import { createRaces, createReader } from './race.mjs';

const file = (name, type) => ({ type, body: readFileSync(new URL(`./public/${name}`, import.meta.url)) });
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
};
const STATUS = { 'bad-request': 400, 'one-at-a-time': 409, 'slow-down': 429, full: 503, 'not-ready': 503, 'no-ai': 503 };

/** One address, or one /64 for IPv6, where a single home holds billions of addresses. */
export function visitorOf(req, trustProxy) {
  let ip = (trustProxy && String(req.headers['x-real-ip'] ?? '').trim()) || req.socket.remoteAddress || 'unknown';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (!isIPv6(ip)) return ip;
  const [head, tail] = ip.split('::'); const h = head ? head.split(':') : []; const t = tail ? tail.split(':') : [];
  return [...h, ...Array(tail === undefined ? 0 : Math.max(0, 8 - h.length - t.length)).fill('0'), ...t].slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':');
}

export function createSite({ runs, book, races = null, shopper = null, trustProxy = false, perAddress = 60 }) {
  const FILES = { '/': file('index.html', 'text/html; charset=utf-8'), '/app.js': file('app.js', 'text/javascript; charset=utf-8'), '/race': file('race.html', 'text/html; charset=utf-8'), '/common.js': file('common.js', 'text/javascript; charset=utf-8'), '/shopper': file('shopper.html', 'text/html; charset=utf-8'), '/shopper.js': file('shopper.js', 'text/javascript; charset=utf-8'), '/race.js': file('race.js', 'text/javascript; charset=utf-8'), '/style.css': file('style.css', 'text/css; charset=utf-8') };
  const ways = WAYS.map(({ id, group, name, button, says, about, expect, code, featured = false }) => ({ id, group, name, button, says, about, expect, code, featured }));
  const jobs = JOBS.map(({ id, name, task, about, trap = false, reads = false }) => ({ id, name, task, about, trap, reads }));
  const score = () => ({ ...book.totals(), ...runs.load() });
  const server = http.createServer({ requestTimeout: 10000, headersTimeout: 8000, connectionsCheckingInterval: 2000 }, async (req, res) => {
    const json = (code, body, extra = {}) => { res.writeHead(code, { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra }); res.end(JSON.stringify(body)); };
    try {
      const path = req.url.split('?')[0];
      if (req.method === 'GET' || req.method === 'HEAD') {
        const f = Object.hasOwn(FILES, path) ? FILES[path] : null;
        if (f) { res.writeHead(200, { ...HEADERS, 'Content-Type': f.type, 'Cache-Control': 'no-cache' }); return res.end(req.method === 'HEAD' ? undefined : f.body); }
        if (path === '/api/ways') return json(200, { ways, jobs, score: score() });
        if (path === '/api/score') return json(200, score());
        if (path === '/api/wall') return json(200, { wall: book.wall() });
        if (path === '/api/shopper') return json(200, { jobs, closed: shopper ? shopper.closed() : 'not-set-up', score: book.totals().ways });
        const sm = /^\/api\/shopper\/([0-9a-f]{32})$/.exec(path); if (sm) { const run = shopper?.view(sm[1]); return run ? json(200, run) : json(404, { error: 'not-found' }); }
        if (path === '/api/race') return races ? json(200, races.summary()) : json(503, { error: 'no-ai', why: 'not-set-up' });
        const rm = /^\/api\/races\/([0-9a-f]{32})$/.exec(path); if (rm) { const race = races?.view(rm[1]); return race ? json(200, race) : json(404, { error: 'not-found' }); }
        const m = /^\/api\/runs\/([0-9a-f]{32})$/.exec(path); const run = m && runs.view(m[1]);
        return run ? json(200, run) : json(404, { error: 'not-found' });
      }
      if (req.method !== 'POST') return json(405, { error: 'not-allowed' });
      if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return json(415, { error: 'bad-request' });
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1000) return json(413, { error: 'bad-request' }, { Connection: 'close' }); }
      let body; try { body = JSON.parse(raw); } catch { body = null; }
      if (!body || typeof body !== 'object') return json(400, { error: 'bad-request' });
      if (path === '/api/runs') {
        const out = runs.start({ way: body.way, gate: body.gate, visitor: visitorOf(req, trustProxy) });
        return out.error ? json(STATUS[out.error], out, out.retryMs ? { 'Retry-After': String(Math.ceil(out.retryMs / 1000)) } : {}) : json(201, runs.view(out.run.id));
      }
      if (path === '/api/shopper') {
        const out = shopper ? shopper.start({ way: body.job, gate: body.gate, visitor: visitorOf(req, trustProxy) }) : { error: 'no-ai', why: 'not-set-up' };
        return out.error ? json(STATUS[out.error], out) : json(201, shopper.view(out.run.id));
      }
      const sa = /^\/api\/shopper\/([0-9a-f]{32})\/answer$/.exec(path);
      if (sa) return (await shopper?.answer(sa[1], body.key, body.yes)) ? json(200, { ok: true }) : json(409, { error: 'too-late' });
      if (path === '/api/races') {
        const out = races ? races.start({ page: body.page, question: body.question, visitor: visitorOf(req, trustProxy) }) : { error: 'no-ai', why: 'not-set-up' };
        return out.error ? json(STATUS[out.error], out) : json(201, races.view(out.race.id));
      }
      const m = /^\/api\/runs\/([0-9a-f]{32})\/answer$/.exec(path);
      if (m) return (await runs.answer(m[1], body.key, body.yes)) ? json(200, { ok: true }) : json(409, { error: 'too-late' });
      return json(404, { error: 'not-found' });
    } catch { if (!res.headersSent) json(500, { error: 'broken' }); else res.destroy(); }
  });
  server.maxConnections = 500;
  // One address can't hold every seat. Behind a proxy all connections come from the proxy, so the proxy must do this.
  const open = new Map();
  if (!trustProxy) server.on('connection', (s) => {
    const from = s.remoteAddress ?? 'unknown'; const n = (open.get(from) ?? 0) + 1; open.set(from, n);
    s.once('close', () => { const left = open.get(from) - 1; if (left > 0) open.set(from, left); else open.delete(from); });
    if (n > perAddress) s.destroy();
  });
  return server;
}

/** Everything together. Used by the command below and by the tests, so they exercise the same thing. */
export async function startPlayground({ port = 8300, host = '127.0.0.1', browserPorts = [9411, 9412], env, trustProxy = false, dataFile = null, limits, race = null, log = () => {} }) {
  const shop = await startShop();
  const answerMs = limits?.answerMs ?? 20000;
  const on = createBrowser({ gate: true, port: browserPorts[0], env, answerMs, log });
  const off = createBrowser({ gate: false, port: browserPorts[1], env, answerMs, log });
  const book = createBook({ file: dataFile, log });
  const runs = createRuns({ shop, on, off, book, limits, log });
  // The race is a separate room: if it cannot start, the tricks still work.
  const meter = race && createMeter({ ...race, file: race.spendFile, log });
  const reader = race && createReader({ ...race, env: Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'PLAYWRIGHT_BROWSERS_PATH'].filter((k) => env?.[k]).map((k) => [k, env[k]])), log });
  const races = race && createRaces({ reader, meter, file: race.file, limits: race.limits, log });
  // One AI shopper at a time, with its own queue, so it can't hold up the tricks.
  const shopper = meter && createRuns({ shop, on, off, book, catalog: jobById, meter, log, limits: { ...limits, lanes: 1, queue: 8, perVisitor: 6, ...race.shopper } });
  const site = createSite({ runs, book, races, shopper, trustProxy });
  const stop = async () => { runs.stop(); shopper?.stop(); book.save(); await races?.close(); await reader?.stop(); await meter?.stop(); site.closeAllConnections(); site.close(); await Promise.all([on.stop(), off.stop()]); await shop.stop(); };
  try {
    if (race) { await races.open(); reader.start({ url: await meter.start(), key: meter.key }); }
    await Promise.all([on.start(), off.start()]);
    await new Promise((ok, bad) => { site.once('error', bad); site.listen(port, host, ok); });
  } catch (e) { await stop(); throw e; }
  return { url: `http://${host}:${site.address().port}`, stop, on, off, runs, shop, races, meter };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { settings } = await import('./settings.mjs');
  const it = await startPlayground({ ...settings, log: (m) => console.log(new Date().toISOString(), m) });
  console.log(`BotLeash playground: ${it.url}`);
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => it.stop().then(() => process.exit(0)));
}
