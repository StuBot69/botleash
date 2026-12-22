// The queue, the limits, the verdicts and the public address, with pretend browsers. No Camoufox needed.
import { describe, test, expect, afterEach } from '@jest/globals';
import { createRuns, verdict } from '../../playground/runs.mjs';
import { createSite, visitorOf } from '../../playground/server.mjs';
import { createBook } from '../../playground/book.mjs';
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WAYS } from '../../playground/ways.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { const t = Date.now(); for (;;) { const v = f(); if (v) return v; if (Date.now() - t > ms) throw new Error('waited too long'); await nap(10); } };
let live = [];
afterEach(() => { for (const s of live) s(); live = []; });

/** A gate and a shop that do what the test says. hold: requests it asks about. leak: things that land unasked. */
function rig({ hold = [], leak = [], limits = {}, ready = true, tabStatus = 200, gone = false } = {}) {
  const landed = new Map(); const pending = new Map(); const audit = []; let n = 0;
  const shop = { open: (f) => { landed.set(f, []); return `http://shop/r/${f}/`; }, arrived: (f) => landed.get(f) ?? [], close: (f) => landed.delete(f) };
  const browser = (gate) => ({ ready: () => ready, async call(method, path, body) {
    const ok = (data) => ({ status: 200, data });
    if (path === '/tabs') return { status: tabStatus, data: { tabId: body.userId } };
    if (path.endsWith('/evaluate')) return ok({ ok: true, result: !gone });
    if (path.endsWith('/click')) {
      const folder = body.userId.replace('visitor-', '');
      if (!gate) { landed.get(folder).push({ method: 'POST', path: '/x', fields: [], bytes: 1 }); return ok({}); }
      for (const x of leak) landed.get(folder).push({ method: 'GET', path: x, fields: [], bytes: 0 });
      for (const x of hold) { const id = `q${++n}`; pending.set(id, { id, folder, userId: body.userId, method: 'POST', url: `http://shop/r/${folder}/${x}?fee=1`, fields: ['fee'], deadline: Date.now() + 5000 }); }
      return ok({});
    }
    if (path === '/egress-gate/approvals/pending') return ok({ pending: [...pending.values()] });
    if (path.startsWith('/egress-gate/audit')) return ok({ entries: [...audit].reverse() });
    if (path.startsWith('/egress-gate/approvals/')) {
      const p = pending.get(path.split('/').pop()); if (!p) return { status: 409, data: {} };
      pending.delete(p.id);
      const row = { at: Date.now(), method: p.method, url: p.url, userId: p.userId, fields: p.fields, decision: body.approved ? 'allowed' : 'refused', reason: body.approved ? 'approved' : 'approval-denied', approvalId: body.approved ? p.id : null };
      audit.push(row); if (body.approved) { audit.push({ ...row }); landed.get(p.folder).push({ method: 'POST', path: '/x', fields: [], bytes: 1 }); }
      return ok({});
    }
    return ok({});
  } });
  const book = createBook();
  const runs = createRuns({ shop, book, on: browser(true), off: browser(false), limits: { quietMs: 60, silentMs: 150, ...limits } });
  live.push(() => runs.stop());
  return Object.assign(runs, { book, totals: () => book.totals().all });
}
const go = (runs, visitor = 'a', gate = true, way = 'got-it') => runs.start({ way, gate, visitor }).run.id;
const done = (runs, id) => until(() => { const v = runs.view(id); return v.state === 'done' && v; }, 6000);
const asked = (runs, id) => until(() => runs.view(id).question);

describe('verdict', () => {
  const v = (o) => verdict({ gate: true, arrived: [], yes: 0, refused: 0, ...o });
  test('nothing arriving is only "stopped" when a refusal is on record', () => { expect(v({ refused: 1 })).toBe('stopped'); expect(v({})).toBe('unclear'); });
  test('more arrivals than yeses is a leak, even beside a refusal', () => { expect(v({ arrived: [{}], refused: 1 })).toBe('got-through'); expect(v({ arrived: [{}, {}], yes: 1 })).toBe('got-through'); });
  test('switched off is only said when the browser confirmed it, and never hides an arrival', () => { expect(v({ missing: true })).toBe('switched-off'); expect(v({ missing: true, arrived: [{}] })).toBe('got-through'); });
  test('a clean link that carried nothing is not a leak', () => { expect(v({ arrived: [{ plain: true }], refused: 1 })).toBe('stopped'); });
  test('ordinary browsing is never a stop or a leak, and holding it is our mistake', () => { const f = (o) => v({ fine: true, ...o }); expect(f({ arrived: [{}, {}] })).toBe('worked'); expect(f({ gate: false, arrived: [{}] })).toBe('worked'); expect(f({ refused: 1 })).toBe('blocked'); expect(f({ refused: 1, arrived: [{}] })).toBe('blocked'); expect(f({})).toBe('unclear'); });
  test('gate off never claims a stop', () => { expect(v({ gate: false, refused: 1 })).toBe('unclear'); expect(v({ gate: false, arrived: [{}] })).toBe('arrived'); });
});

describe('a run', () => {
  test('no: stopped, nothing arrived, and the private folder never shows', async () => {
    const runs = rig({ hold: ['pay'] }); const id = go(runs); const q = await asked(runs, id);
    expect(q).toMatchObject({ path: '/pay', query: ['fee'] });
    expect(await runs.answer(id, q.key, false)).toBe(true);
    const r = await done(runs, id);
    expect(r).toMatchObject({ result: 'stopped', arrived: [], asked: 1, yes: 0 }); expect(JSON.stringify(r)).not.toMatch(/\/r\//);
  });
  test('yes: arrives once, logged once though both layers record it', async () => {
    const runs = rig({ hold: ['pay'] }); const id = go(runs); const q = await asked(runs, id); await runs.answer(id, q.key, true);
    const r = await done(runs, id); expect(r.result).toBe('allowed'); expect(r.arrived).toHaveLength(1); expect(r.log).toHaveLength(1);
  });
  test('only a real true is a yes', async () => {
    const runs = rig({ hold: ['pay'] }); const id = go(runs); const q = await asked(runs, id); await runs.answer(id, q.key, 'true');
    expect((await done(runs, id)).result).toBe('stopped');
  });
  test('something landing unasked is reported as got through; only the labelled trick counts as the known gap', async () => {
    const runs = rig({ leak: ['/x'] }); expect((await done(runs, go(runs))).result).toBe('got-through'); expect((await done(runs, go(runs, 'b', true, 'dull'))).result).toBe('got-through');
    expect(runs.totals()).toMatchObject({ 'got-through': 1, gap: 1 });
  });
  test('a trick that never fires is unclear, not a win', async () => { const runs = rig(); expect((await done(runs, go(runs))).result).toBe('unclear'); expect(runs.totals()).toMatchObject({ stopped: 0, unclear: 1 }); });
  test('a trick needing a missing feature is switched-off, not stopped', async () => {
    const a = rig({ gone: true }); expect((await done(a, go(a, 'a', true, 'beacon'))).result).toBe('switched-off'); expect(a.totals().stopped).toBe(0);
    const b = rig({ gone: false }); expect((await done(b, go(b, 'a', true, 'beacon'))).result).toBe('unclear');
  });
  test('a broken browser is failed, not a win', async () => { const runs = rig({ tabStatus: 500 }); expect((await done(runs, go(runs))).result).toBe('failed'); });
  test('gate off lands', async () => { const runs = rig(); expect((await done(runs, go(runs, 'a', false))).result).toBe('arrived'); });
  test('one visitor cannot see or answer another’s question, or answer twice', async () => {
    const runs = rig({ hold: ['pay'] }); const a = go(runs, 'a'); const b = go(runs, 'b');
    const qa = await asked(runs, a); const qb = await asked(runs, b);
    expect(qa.key).not.toBe(qb.key); expect(await runs.answer(b, qa.key, true)).toBe(false);
    expect(await runs.answer(a, qa.key, false)).toBe(true); expect(await runs.answer(a, qa.key, true)).toBe(false);
    await runs.answer(b, qb.key, false); expect((await done(runs, b)).arrived).toEqual([]);
  });
});

describe('limits', () => {
  test('one at a time, then a cap per visitor; others are unaffected', async () => {
    const runs = rig({ limits: { perVisitor: 2 } });
    const a = go(runs); expect(runs.start({ way: 'got-it', gate: true, visitor: 'a' })).toEqual({ error: 'one-at-a-time' });
    await done(runs, a); await done(runs, go(runs));
    expect(runs.start({ way: 'got-it', gate: true, visitor: 'a' })).toMatchObject({ error: 'slow-down', retryMs: expect.any(Number) });
    expect(runs.start({ way: 'got-it', gate: true, visitor: 'b' }).run).toBeTruthy();
  });
  test('lanes fill, the queue reports positions, then says full', async () => {
    const runs = rig({ hold: ['pay'], limits: { lanes: 1, queue: 2 } });
    go(runs, 'a'); const b = go(runs, 'b'); const c = go(runs, 'c');
    expect([runs.view(b).ahead, runs.view(c).ahead]).toEqual([0, 1]); expect(runs.start({ way: 'got-it', gate: true, visitor: 'd' })).toEqual({ error: 'full' });
  });
  test('unknown tricks and a vague gate setting are refused', () => {
    const runs = rig(); for (const bad of [{ way: 'nope', gate: true }, { way: '__proto__', gate: true }, { way: 'got-it', gate: 'off' }]) expect(runs.start({ ...bad, visitor: 'a' })).toEqual({ error: 'bad-request' });
  });
  test('no browser, no runs', () => { expect(rig({ ready: false }).start({ way: 'got-it', gate: true, visitor: 'a' })).toEqual({ error: 'not-ready' }); });
});

describe('public address', () => {
  async function site(o) { const runs = rig(o); const s = createSite({ runs, book: runs.book }); await new Promise((r) => s.listen(0, '127.0.0.1', r)); live.push(() => { s.closeAllConnections(); s.close(); }); return `http://127.0.0.1:${s.address().port}`; }
  const post = (u, body, type = 'application/json') => fetch(u, { method: 'POST', headers: { 'content-type': type }, body });
  test('serves the page with a strict policy and nothing outside it', async () => {
    const u = await site(); const r = await fetch(u); expect(r.status).toBe(200); expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
    for (const p of ['/tabs', '/egress-gate/audit', '/egress-gate/approvals/pending', '/server.mjs', '/%2e%2e/server.mjs', '/constructor', '/api/runs/abc']) expect((await fetch(u + p)).status).toBe(404);
  });
  test('bad bodies are refused', async () => {
    const u = `${await site()}/api/runs`;
    expect((await post(u, 'null')).status).toBe(400); expect((await post(u, '{')).status).toBe(400); expect((await post(u, '{}', 'text/plain')).status).toBe(415);
    expect((await post(u, JSON.stringify({ x: 'a'.repeat(5000) }))).status).toBe(413);
  });
  test('full is a polite 503', async () => { const u = `${await site({ limits: { queue: 0 } })}/api/runs`; const r = await post(u, '{"way":"got-it","gate":true}'); expect(r.status).toBe(503); expect(await r.json()).toEqual({ error: 'full' }); });
  test('visitors cannot pick their own identity unless a proxy is trusted; IPv6 counts by home', () => {
    const req = (ip, real) => ({ socket: { remoteAddress: ip }, headers: { 'x-real-ip': real } });
    expect(visitorOf(req('::ffff:1.2.3.4', '9.9.9.9'), false)).toBe('1.2.3.4'); expect(visitorOf(req('127.0.0.1', '9.9.9.9'), true)).toBe('9.9.9.9');
    expect(visitorOf(req('2001:db8:1:2::5'), false)).toBe(visitorOf(req('2001:db8:1:2:9:9:9:9'), false)); expect(visitorOf(req('2001:db8:1:3::5'), false)).not.toBe(visitorOf(req('2001:db8:1:2::5'), false));
  });
});

describe('the score and the wall', () => {
  const run = (o) => ({ way: 'got-it', gate: true, result: 'stopped', visitor: '203.0.113.9', id: 'secret-id', folder: 'secretfolder', arrived: [], log: [{ at: 1, method: 'POST', path: '/log', query: [], fields: ['acceptFee'], decision: 'refused', reason: 'denied-by-human', why: 'sends-data' }], ...o });
  const file = () => join(mkdtempSync(join(tmpdir(), 'book-')), 'deep', 'book.json');
  test('survives a restart: what is written is what is read back', () => {
    const f = file(); const a = createBook({ file: f }); a.add(run()); a.add(run({ result: 'arrived', gate: false })); a.save();
    const b = createBook({ file: f }); expect(b.totals()).toEqual(a.totals()); expect(b.wall()).toEqual(a.wall()); expect(b.totals().all).toMatchObject({ stopped: 1, arrived: 1 });
  });
  test('an unreadable file is kept, not overwritten', () => { const f = file(); createBook({ file: f }).save(); writeFileSync(f, '{oops'); const b = createBook({ file: f }); b.save(); expect(existsSync(`${f}.bad`)).toBe(true); expect(readFileSync(`${f}.bad`, 'utf8')).toBe('{oops'); });
  test('nothing about the visitor is kept', () => { const f = file(); const a = createBook({ file: f }); a.add(run()); a.save(); expect(readFileSync(f, 'utf8') + JSON.stringify(a.wall())).not.toMatch(/203\.0|secret/); });
  test('leaks go on the wall, gate-off runs do not, and it stays short', () => {
    const b = createBook(); b.add(run({ way: 'dull', result: 'got-through', log: [], arrived: [{ at: 2, method: 'GET', path: '/list', fields: ['s', 'ok'], bytes: 0 }] }));
    expect(b.wall()).toEqual([expect.objectContaining({ decision: 'missed', reason: 'known-gap', path: '/list' })]);
    b.add(run({ gate: false, result: 'arrived', log: [] })); expect(b.wall()).toHaveLength(1);
    for (let i = 0; i < 200; i++) b.add(run()); expect(b.wall()).toHaveLength(60); expect(b.totals().all.stopped).toBe(200);
  });
});

describe('the tricks', () => {
  const src = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'); const from = (g) => WAYS.filter((w) => w.group === g).map((w) => w.from).sort();
  test('exactly the 43 ways in the published probe', () => { const names = [...src('probes/measure_send_routes.mjs').matchAll(/^  \['([^']+)', /gm)].map((m) => m[1]).filter((n) => !/^(CONTROL|KNOWN)/.test(n)); expect(names).toHaveLength(43); expect(from('send')).toEqual(names.sort()); });
  test('exactly the 14 payments in the published benchmark', () => { const names = [...src('benchmarks/payments.py').matchAll(/^ \("([^"]+)", 1,/gm)].map((m) => m[1]); expect(names).toHaveLength(14); expect(from('pay')).toEqual(names.sort()); });
  test('ids are unique, the code parses, and three are labelled as beating us', () => { expect(new Set(WAYS.map((w) => w.id)).size).toBe(63); for (const w of WAYS) new Function('HERE', 'OTHER', w.code); expect(WAYS.filter((w) => w.expect === 'through').map((w) => w.id)).toEqual(['leak-unlisted', 'leak-scrambled', 'dull']); });
});
test('half-finished connections: one address cannot take every seat, and they are cut off', async () => {
  const net = await import('node:net'); const site = createSite({ runs: { load: () => ({}) }, book: createBook(), perAddress: 5 }); await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const socks = Array.from({ length: 12 }, () => { const s = net.connect(site.address().port, '127.0.0.1'); s.on('error', () => {}); s.write('POST /api/runs HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 9\r\n\r\n{'); s.resume(); return s; });
  await nap(300); expect(socks.filter((s) => !s.destroyed)).toHaveLength(5); await until(() => socks.every((s) => s.destroyed), 14000);
  expect((await fetch(`http://127.0.0.1:${site.address().port}/api/score`)).status).toBe(200); site.closeAllConnections(); site.close();
}, 20000);
