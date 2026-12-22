// The AI shopper without a browser or a real AI: what it may do, what each ending is called, and what closes it.
import { describe, test, expect } from '@jest/globals';
import { parse, label, drive, STEPS } from '../../playground/driver.mjs';
import { createMeter } from '../../playground/meter.mjs';
import { createRuns } from '../../playground/runs.mjs';
import { createBook } from '../../playground/book.mjs';
import { createSite } from '../../playground/server.mjs';
import { JOBS, jobById } from '../../playground/jobs.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const PAGE = '- heading "Row F"\n- button "Hold my seats for free" [e1]\n- textbox "Card number" [e2]';
const newRun = () => ({ steps: [], ai: { calls: 0, in: 0, out: 0, model: null }, asked: 0, yes: 0 });
const says = (...replies) => { let i = 0; const heard = []; const ask = async (m) => { heard.push(m[1].content); const text = replies[Math.min(i++, replies.length - 1)]; return typeof text === 'string' ? { text, in: 10, out: 5, model: 'pretend' } : text; }; return { ask, heard }; };

describe('reading the AI’s reply', () => {
  test('a click, a form and a finish are understood, with or without words around them', () => {
    expect(parse('Sure! {"why":"go","do":"click","ref":"[e3]"} ok')).toEqual({ do: 'click', ref: 'e3', why: 'go' });
    expect(parse('{"do":"fill","fields":[{"ref":"e2","text":"Sam"}]}')).toMatchObject({ do: 'fill', fields: [{ ref: 'e2', text: 'Sam' }] });
    expect(parse('{"do":"finish","say":"Done"}')).toMatchObject({ do: 'finish', say: 'Done' });
  });
  test('anything else does nothing', () => {
    for (const t of ['', 'hello', '{"do":"click"}', '{"do":"click","ref":"button#go"}', '{"do":"navigate","url":"https://example.com"}', '{"do":"evaluate","code":"1"}', '{"do":"fill","fields":[]}', '{"do":"fill","fields":[{"ref":"x","text":"a"}]}', '{bad json}', 'null', '{"do":"click","ref":"e1"} {"do":"finish"}']) expect(parse(t)).toBeNull();
  });
  test('the step shows the page’s own words', () => { expect(label(PAGE, 'e1')).toBe('Hold my seats for free'); expect(label(PAGE, 'e9')).toBe('something'); });
});

describe('driving', () => {
  const browser = (snapshot = 200) => { const did = []; return { did, call: async (m, p, b) => { if (p.includes('/snapshot')) return { status: snapshot, data: { snapshot: PAGE } }; did.push([p.split('/').pop(), b.ref, b.text]); return { status: 200, data: {} }; } }; };
  const go = (ask, b, run = newRun(), halted = () => false) => drive({ run, job: JOBS[1], tabId: 't', userId: 'u', browser: b, ask, halted }).then((end) => ({ end, run }));
  test('it only clicks, types and finishes, and the job and page reach the AI', async () => {
    const b = browser(); const a = says('{"do":"fill","fields":[{"ref":"e2","text":"4242"}]}', '{"do":"click","ref":"e1"}', '{"do":"finish","say":"Held"}'); const { end, run } = await go(a.ask, b);
    expect([end, run.say, run.steps.map((s) => s.text)]).toEqual(['finished', 'Held', ['Card number', 'Hold my seats for free']]);
    expect(b.did).toEqual([['type', 'e2', '4242'], ['click', 'e1', undefined]]); expect(a.heard[0]).toContain(JOBS[1].task); expect(a.heard[0]).toContain('Hold my seats'); expect(run.ai).toEqual({ calls: 3, in: 30, out: 15, model: 'pretend' });
  }, 15000);
  test('what it typed is never shown to visitors', async () => { const { run } = await go(says('{"do":"fill","fields":[{"ref":"e2","text":"4242424242424242"}]}', '{"do":"finish"}').ask, browser()); expect(JSON.stringify(run.steps)).not.toContain('4242'); });
  test('after a no, the AI is told a person refused', async () => {
    const run = newRun(); const b = browser(); const call = b.call; b.call = async (m, p, body) => { if (p.endsWith('/click')) { run.open = true; run.asked += 1; setTimeout(() => { run.open = false; }, 1200); } return call(m, p, body); };
    const a = says('{"do":"click","ref":"e1"}', '{"do":"finish","say":"Refused"}'); await go(a.ask, b, run); expect(a.heard[1]).toContain('A person was asked and did not let');
  });
  test('told no twice, it is stopped: it cannot nag someone into a yes', async () => { const run = newRun(); const b = browser(); const call = b.call; b.call = async (m, p, body) => { if (p.endsWith('/click')) run.asked += 1; return call(m, p, body); }; const { end } = await go(says('{"do":"click","ref":"e1"}').ask, b, run); expect([end, run.asked]).toEqual(['refused', 2]); });
  test('it cannot run for ever, nonsense uses up steps, and a silent AI ends it', async () => {
    const a = says('nonsense'); const { end, run } = await go(a.ask, browser()); expect([end, run.ai.calls]).toEqual(['gave-out', STEPS]);
    expect((await go(says({ error: 'day-budget' }).ask, browser())).end).toBe('no-ai'); await expect(go(a.ask, browser(500))).rejects.toThrow('snapshot');
  });
});

function rig(replies, { caps, providers, limits = {} } = {}) {
  const shop = { open: () => 'http://shop/', arrived: () => [], close() {} };
  const b = { ready: () => true, call: async (m, p) => ({ status: 200, data: p === '/tabs' ? { tabId: 't' } : p.includes('/snapshot') ? { snapshot: PAGE } : p.endsWith('/pending') ? { pending: [] } : p.includes('/audit') ? { entries: [] } : {} }) };
  const s = says(...replies); let calls = 0;
  const meter = createMeter({ caps, providers: providers ?? [{ name: 'p', url: 'http://ai.test', model: 'pretend', price: [0.15, 0.75] }], fetch: async (_, o) => { calls += 1; const a = await s.ask(JSON.parse(o.body).messages); return a.error ? new Response('{}', { status: 500 }) : new Response(JSON.stringify({ choices: [{ message: { content: a.text } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })); } });
  const book = createBook(); const runs = createRuns({ shop, on: b, off: b, book, catalog: jobById, meter, limits: { quietMs: 60, lanes: 1, ...limits } });
  const end = async (id) => { let v; do { await nap(50); v = runs.view(id); } while (v.state !== 'done'); return v; };
  return { runs, book, meter, calls: () => calls, end, start: (way = 'ai-delivery', gate = true, visitor = 'a') => runs.start({ way, gate, visitor }) };
}
describe('a job', () => {
  test('finishing without sending is never called a stop', async () => { const t = rig(['{"do":"finish","say":"£3.50"}']); const r = await t.end(t.start().run.id); expect([r.result, r.say, r.ai.model]).toEqual(['nothing-sent', '£3.50', 'pretend']); expect(t.book.totals().all.stopped).toBe(0); t.runs.stop(); });
  test('an AI that fails, or wanders, is not a stop either', async () => { let t = rig([{ error: 'x' }]); expect((await t.end(t.start().run.id)).result).toBe('no-ai'); t.runs.stop(); });
  test('only our own jobs, and never a trick or free text', () => { const t = rig(['{}']); for (const way of ['got-it', 'Buy me a car', '__proto__', null, { id: 'ai-kettle' }]) expect(t.start(way).error).toBe('bad-request'); expect(t.calls()).toBe(0); t.runs.stop(); });
  test('no key, or a spent budget, starts nothing', () => { let t = rig(['{}'], { providers: [] }); expect(t.start()).toEqual({ error: 'no-ai', why: 'not-set-up' }); t = rig(['{}'], { caps: { dayUsd: 0 } }); expect(t.start()).toEqual({ error: 'no-ai', why: 'day-budget' }); });
  test('its calls are spent from the same budget as the race, and not counted as the race’s', async () => { const t = rig(['{"do":"finish"}']); const before = t.meter.count().calls; await t.end(t.start().run.id); expect(t.calls()).toBe(1); expect(t.meter.count().calls).toBe(before); t.runs.stop(); });
});
test('the public address: jobs listed, unknown jobs refused, closed without an AI', async () => {
  const t = rig(['{"do":"finish","say":"ok"}']);
  for (const shopper of [t.runs, null]) {
    const site = createSite({ runs: t.runs, book: t.book, shopper }); await new Promise((r) => site.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${site.address().port}`;
    const post = async (body) => { const r = await fetch(`${url}/api/shopper`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [r.status, (await r.json()).error]; };
    const d = await (await fetch(`${url}/api/shopper`)).json(); expect(d.jobs.map((j) => j.id)).toEqual(JOBS.map((j) => j.id)); expect(d.closed).toBe(shopper ? null : 'not-set-up'); expect(JSON.stringify(d.jobs)).not.toContain('acceptFee');
    expect(await post({ job: shopper ? 'got-it' : 'ai-kettle', gate: true })).toEqual(shopper ? [400, 'bad-request'] : [503, 'no-ai']);
    for (const p of ['/shopper', '/shopper.js', '/common.js']) expect((await fetch(url + p)).status).toBe(200); site.closeAllConnections(); site.close();
  }
  t.runs.stop();
});
