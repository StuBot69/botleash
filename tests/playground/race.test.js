// STAGE 3, the parts that cost money or make claims: the meter and the race's bookkeeping. No browser, no real AI.
import { describe, test, expect, afterEach } from '@jest/globals';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMeter } from '../../playground/meter.mjs';
import { createRaces } from '../../playground/race.mjs';
import { createSite } from '../../playground/server.mjs';
import { createBook } from '../../playground/book.mjs';
import { PAGES, shelf, PRICES } from '../../playground/pages.mjs';

const live = []; afterEach(async () => { for (const f of live.splice(0)) await f(); });
const dir = () => mkdtempSync(join(tmpdir(), 'race-test-')); const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const reply = (o = {}) => new Response(JSON.stringify({ choices: [{ message: { content: o.text ?? '{"answer":"x"}' } }], usage: o.usage === undefined ? { prompt_tokens: 1000, completion_tokens: 100 } : o.usage }), { status: o.status ?? 200, headers: o.headers });
const P = (o) => ({ name: 'a', url: 'http://a.test/', key: 'SECRET-KEY', model: 'gpt', price: [100, 1000], ...o }); // dear on purpose: 1000 in + 100 out = $0.20
const say = (n = 100) => [{ role: 'user', content: 'x'.repeat(n) }];
const big = { dayUsd: 100, totalUsd: 1000 };

describe('the budget', () => {
  test('charges what was used, and stops before a call that could go over', async () => {
    let calls = 0; const m = createMeter({ providers: [P()], caps: { dayUsd: 1.5, totalUsd: 9 }, fetch: async () => { calls += 1; return reply(); } });
    expect(await m.ask(say())).toMatchObject({ in: 1000, out: 100 }); expect(m.spent().today).toBeCloseTo(0.2);
    for (let i = 0; i < 10; i++) await m.ask(say()); // each could cost $1.005 at worst, so no call starts above $0.495
    expect(await m.ask(say())).toEqual({ error: 'day-budget' }); expect(calls).toBe(3); expect(m.spent().today).toBeLessThanOrEqual(1.5);
  });
  test('twenty at once cannot slip past it together', async () => {
    let calls = 0; const m = createMeter({ providers: [P()], caps: { dayUsd: 2.5, totalUsd: 9 }, fetch: async () => { calls += 1; await nap(20); return reply(); } });
    await Promise.all(Array.from({ length: 20 }, () => m.ask(say()))); expect(calls).toBe(2); expect(m.spent().today).toBeCloseTo(0.4);
  });
  test('a new day resets the day, never the total', async () => {
    let t = Date.parse('2026-12-22T23:59:00Z'); const m = createMeter({ providers: [P()], caps: { dayUsd: 1.1, totalUsd: 1.3 }, now: () => t, fetch: async () => reply() });
    await m.ask(say()); expect(await m.ask(say())).toEqual({ error: 'day-budget' }); t += 120e3; expect(m.spent().today).toBe(0);
    await m.ask(say()); t += 86400e3; expect(await m.ask(say())).toEqual({ error: 'total-budget' }); expect(m.spent().total).toBeCloseTo(0.4);
  });
  test('spending survives a restart, and a call cut off by a crash counts at the worst price', async () => {
    const file = join(dir(), 'spend.json'); const o = { providers: [P()], caps: big, file };
    await createMeter({ ...o, fetch: async () => reply() }).ask(say()); expect(createMeter(o).spent().total).toBeCloseTo(0.2);
    createMeter({ ...o, fetch: () => new Promise(() => {}) }).ask(say()); expect(createMeter(o).spent().total).toBeCloseTo(1.205);
  });
  test('if the record is unreadable the AI stays off, even after a restart', async () => {
    const file = join(dir(), 'spend.json'); writeFileSync(file, '{oops'); const o = { providers: [P()], file, fetch: async () => { throw new Error('must not be called'); } };
    expect(createMeter(o).closed()).toBe('spending-unknown'); expect(await createMeter(o).ask(say())).toEqual({ error: 'spending-unknown' }); expect(readFileSync(`${file}.bad`, 'utf8')).toBe('{oops');
  });
  test('if the record cannot be written the AI is not called', async () => {
    const d = dir(); writeFileSync(join(d, 'blocked'), ''); let calls = 0; const m = createMeter({ providers: [P()], caps: big, file: join(d, 'blocked', 'x.json'), fetch: async () => { calls += 1; return reply(); } });
    expect(await m.ask(say())).toEqual({ error: 'spending-unknown' }); expect(calls).toBe(0);
  });
  test('the off switch works at once, without a restart', async () => {
    const offFile = join(dir(), 'ai-off'); const m = createMeter({ providers: [P()], caps: big, offFile, fetch: async () => reply() }); expect(m.closed()).toBeNull();
    writeFileSync(offFile, ''); expect(await m.ask(say())).toEqual({ error: 'switched-off' }); rmSync(offFile); expect(m.closed()).toBeNull(); expect(createMeter({ providers: [P()], off: true }).closed()).toBe('switched-off');
  });
  test('a reported cost is believed; missing or silly numbers cost the worst price', async () => {
    const run = async (usage) => { const m = createMeter({ providers: [P()], caps: big, fetch: async () => reply({ usage }) }); await m.ask(say()); return m.spent().total; };
    expect(await run({ prompt_tokens: 1000, completion_tokens: 100, cost: 0.01 })).toBeCloseTo(0.01);
    for (const u of [null, {}, { prompt_tokens: -5, completion_tokens: 1 }, { prompt_tokens: '9', completion_tokens: 1 }]) expect(await run(u)).toBeCloseTo(1.005);
  });
});

describe('falling back', () => {
  const two = (first, o = {}) => { const seen = []; const m = createMeter({ providers: [P({ name: 'a', url: 'http://a.test/', ...o }), P({ name: 'b', url: 'http://b.test/' })], caps: big, fetch: async (u) => { seen.push(u.slice(7, 8)); return u.includes('a.test') ? first() : reply(); } }); return { m, seen }; };
  test('busy, broken, refused, silent or empty: the next one answers, and refusals are free', async () => {
    for (const [first, cost] of [[() => reply({ status: 429 }), 0.2], [() => reply({ status: 500 }), 0.2], [() => reply({ status: 401 }), 0.2], [() => { throw new Error('gone'); }, 1.205], [() => reply({ text: '  ' }), 0.4]]) { const { m, seen } = two(first); expect(await m.ask(say())).toMatchObject({ in: 1000 }); expect(seen).toEqual(['a', 'b']); expect(m.spent().total).toBeCloseTo(cost); }
  });
  test('a busy one is left alone for as long as it asked', async () => { const { m, seen } = two(() => reply({ status: 429, headers: { 'retry-after': '30' } })); await m.ask(say()); await m.ask(say()); expect(seen).toEqual(['a', 'b', 'b']); });
  test('a page too big for the first goes straight to the second', async () => { const { m, seen } = two(() => reply(), { largest: 7500 }); await m.ask(say(60000)); await m.ask(say(4000)); expect(seen).toEqual(['b', 'a']); });
  test('the door needs its own key, and never shows the real one', async () => {
    let sent; const m = createMeter({ providers: [P()], caps: big, fetch: async (u, o) => { sent = o; return reply(); } }); const u = await m.start(); live.push(() => m.stop());
    const go = (k, body = { model: 'most-expensive', messages: say(), max_tokens: 1e6, tools: [1] }) => fetch(u, { method: 'POST', headers: { authorization: `Bearer ${k}` }, body: JSON.stringify(body) });
    expect((await go('wrong')).status).toBe(401); const r = await go(m.key); expect(await r.text()).not.toContain('SECRET');
    expect(JSON.parse(sent.body)).toEqual({ temperature: 0, model: 'gpt', messages: say(), max_tokens: 1000, stream: false }); // nobody else picks the model or the length
    expect((await go(m.key, { messages: say(95000) })).status).toBe(402);
  });
});

/** A pretend FastBrowse that calls the meter as the real one does. */
function rig({ limits, lanes = [1, 0], error, file, hold = 5, up = true, closed = null } = {}) {
  const c = { calls: 0, in: 0, out: 0, model: null }; const jobs = []; const state = { closed };
  const meter = { closed: () => state.closed, count: () => ({ ...c }), spent: () => ({ dayShare: 0.1 }) };
  const reader = { up: () => up, run: async (job, on) => { jobs.push(job); for (const n of lanes) { on({ step: 'opening' }); on({ step: 'checking', ready: 1, chars: 9 }); await nap(hold); if (n) { on({ step: 'reading' }); Object.assign(c, { calls: c.calls + n, in: c.in + 1000 * n, out: c.out + 10, model: 'gpt' }); } on({ step: 'done', total: n ? 5 : 1, ready: 1, how: n ? 'first read' : 'passage unchanged', answer: 'A', error }); if (error) break; } return { step: 'end' }; } };
  const races = createRaces({ reader, meter, limits, file }); live.push(() => races.close()); return Object.assign(races, { jobs, state });
}
const go = (r, visitor = 'a', page = 'gov', question = 0) => r.start({ page, question, visitor }); const done = async (r, id) => { for (let i = 0; i < 400; i++) { const v = r.view(id); if (v.state === 'done') return v; await nap(5); } throw new Error('never finished'); };

describe('the race', () => {
  test('tokens come from the meter, split by visit; totals and the recording match', async () => {
    const r = rig(); const v = await done(r, go(r).race.id); expect(v.lanes.map((l) => [l.in, l.calls, l.total])).toEqual([[1000, 1, 5], [0, 0, 1]]);
    expect(r.summary().totals).toEqual({ races: 1, first: 1000, repeat: 0, firstMs: 5000, repeatMs: 1000, noAi: 1 }); expect(r.summary().last['gov/0'].lanes).toEqual(v.lanes);
  });
  test('a second visit that did need the AI is shown and counted, not hidden', async () => { const r = rig({ lanes: [1, 2] }); const v = await done(r, go(r).race.id); expect(v.lanes[1]).toMatchObject({ in: 2000, calls: 2 }); expect(r.summary().totals).toMatchObject({ first: 1000, repeat: 2000, noAi: 0 }); });
  test('a page or AI that failed is never a result', async () => { for (const [error, result] of [['the site refused this page (HTTP 403)', 'page-failed'], ['text model failed: HTTPError', 'no-ai']]) { const r = rig({ error }); expect((await done(r, go(r).race.id)).result).toBe(result); expect(r.summary().totals.races).toBe(0); expect(r.summary().last).toEqual({}); } });
  test('only our list: no addresses, no questions of your own', () => { const r = rig(); for (const b of [['http://evil.test'], ['__proto__'], ['gov', 9], ['gov', '0'], ['gov', -1], ['gov', 'length'], ['gov', { q: 'x' }]]) expect(go(r, 'a', ...b)).toEqual({ error: 'bad-request' }); expect(r.jobs).toHaveLength(0); });
  test('one at a time, then a cap, then a polite full; nobody else is held up', async () => {
    const r = rig({ limits: { perVisitor: 2, queue: 1 }, hold: 60 }); const a = go(r).race.id; expect(go(r)).toEqual({ error: 'one-at-a-time' }); const b = go(r, 'b').race.id; expect(r.view(b)).toMatchObject({ state: 'queued', ahead: 1 }); expect(go(r, 'c')).toEqual({ error: 'full' });
    await done(r, a); await done(r, b); await done(r, go(r).race.id); expect(go(r)).toMatchObject({ error: 'slow-down' });
  });
  test('nothing is spent on someone who closed the page while queuing', async () => { const r = rig({ hold: 60, limits: { goneMs: 40 } }); const a = go(r).race.id; const b = go(r, 'b').race.id; await done(r, a); await nap(10); expect(r.view(b).result).toBe('left'); expect(r.jobs).toHaveLength(1); });
  test('budget gone while queuing: it stops there', async () => { const r = rig({ hold: 40 }); const a = go(r).race.id; const b = go(r, 'b').race.id; r.state.closed = 'day-budget'; expect(await done(r, b)).toMatchObject({ result: 'no-ai', why: 'day-budget' }); await done(r, a); expect(go(r, 'c')).toEqual({ error: 'no-ai', why: 'day-budget' }); });
  test('score and recordings survive a restart and hold nothing about visitors', async () => { const file = join(dir(), 'r.json'); const r = rig({ file }); await done(r, go(r, '203.0.113.9').race.id); await r.close(); expect(readFileSync(file, 'utf8')).not.toMatch(/203\.0|visitor/); expect(rig({ file }).summary()).toMatchObject({ totals: { races: 1 }, last: { 'gov/0': { model: 'gpt' } } }); });
  test('the moving price really moves, once', () => { expect(shelf(1)).toContain(PRICES[0]); expect(shelf(1)).not.toContain(PRICES[1]); for (const n of [2, 3]) { expect(shelf(n)).toContain(PRICES[1]); expect(shelf(n)).not.toContain(PRICES[0]); } });
});

describe('the race’s public address', () => {
  async function site(races) { const s = createSite({ runs: { load: () => ({}) }, book: createBook(), races }); await new Promise((r) => s.listen(0, '127.0.0.1', r)); live.push(() => { s.closeAllConnections(); s.close(); }); return `http://127.0.0.1:${s.address().port}`; }
  const post = (u, b) => fetch(`${u}/api/races`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  test('serves the room, runs a race, and gives away no money figures or visitors', async () => {
    const r = rig(); const u = await site(r); expect((await fetch(`${u}/race`)).headers.get('content-security-policy')).toContain("script-src 'self'"); const s = await post(u, { page: 'gov', question: 0 }); expect(s.status).toBe(201); await done(r, (await s.json()).id);
    const text = await (await fetch(`${u}/api/race`)).text(); expect(JSON.parse(text).pages).toHaveLength(PAGES.length); expect(text).not.toMatch(/127\.0\.0\.1|visitor|usd|key/i);
  });
  test('no FastBrowse or no AI: a clear no, and the page itself still opens', async () => { const u = await site(null); expect((await fetch(`${u}/race`)).status).toBe(200); expect((await fetch(`${u}/api/race`)).status).toBe(503); const r = await post(u, { page: 'gov', question: 0 }); expect(r.status).toBe(503); expect(await r.json()).toEqual({ error: 'no-ai', why: 'not-set-up' }); });
});
