// STAGE 3 with the real FastBrowse and a real Chromium. The AI is a stand-in that answers from the page text it is sent,
// so this costs nothing and still shows what the AI was, and was not, given.
import { test, expect, beforeAll, afterAll } from '@jest/globals';
import http from 'node:http';
import { createMeter } from '../../playground/meter.mjs';
import { createRaces, createReader } from '../../playground/race.mjs';
import { settings } from '../../playground/settings.mjs';
import { shelf, PRICES } from '../../playground/pages.mjs';

const shown = []; let meter; let reader; let races; let still; let down = false; const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const up = async () => { for (let i = 0; i < 300 && !reader.up(); i++) await nap(100); expect(reader.up()).toBe(true); };
const ai = async (_, o) => {
  if (down) return new Response('{}', { status: 500 });
  const text = JSON.parse(o.body).messages.at(-1).content; shown.push(text); const line = /Copper kettle\s+(Price: (£[\d.]+))/.exec(text);
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(line ? { answer: line[2], evidence: `Copper kettle\n${line[1]}` } : { answer: 'NOT_FOUND', evidence: '' }) } }], usage: { prompt_tokens: Math.ceil(text.length / 4), completion_tokens: 20 } }));
};
beforeAll(async () => {
  if (!settings.race) throw new Error('FastBrowse not found: this test must run, not skip. Set PLAYGROUND_FASTBROWSE.');
  still = http.createServer((q, r) => { r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(shelf(1)); }); await new Promise((r) => still.listen(0, '127.0.0.1', r));
  meter = createMeter({ providers: [{ name: 'pretend', url: 'http://ai.test', model: 'pretend', price: [0, 0] }], fetch: ai });
  reader = createReader({ ...settings.race, env: settings.env }); races = createRaces({ reader, meter }); await races.open(); reader.start({ url: await meter.start(), key: meter.key }); await up();
}, 60000);
afterAll(async () => { await races?.close(); await reader?.stop(); await meter?.stop(); still?.closeAllConnections(); still?.close(); }, 30000);

async function twice(url) { const done = []; const before = meter.count().calls; const end = await reader.run({ id: 'x', url, question: 'What does the copper kettle cost?' }, (e) => { if (e.step === 'done') done.push({ ...e, calls: meter.count().calls - before }); }, 60000); return { done, end }; }
async function race() { const { race: r, error } = races.start({ page: 'price', question: 0, visitor: String(Math.random()) }); expect(error).toBeUndefined(); let v; do { await nap(100); v = races.view(r.id); } while (v.state !== 'done'); return v; }

test('nothing changed: the page is opened again, but the AI is not called', async () => {
  const { done } = await twice(`http://127.0.0.1:${still.address().port}/`);
  expect(done.map((d) => [d.answer, d.how, d.calls])).toEqual([[PRICES[0], 'first read', 1], [PRICES[0], 'passage unchanged', 1]]); expect(done[1].ready).toBeGreaterThan(0);
}, 60000);
test('the price moved: the second visit says so, and never repeats the old price', async () => {
  const v = await race(); expect(v.result).toBe('finished'); expect(v.lanes.map((l) => l.answer)).toEqual(PRICES); expect(v.lanes[1].calls).toBeGreaterThan(0); expect(v.lanes[0].in).toBeGreaterThan(0);
}, 60000);
test('every race starts from nothing: the last one’s memory is gone', async () => { const v = await race(); expect(v.lanes[0]).toMatchObject({ how: 'first read', calls: 1 }); }, 60000);
test('a crashed reader comes back by itself', async () => { const pid = reader.pid(); process.kill(pid, 'SIGKILL'); await nap(500); expect(races.summary().closed).not.toBeNull(); await up(); expect(reader.pid()).not.toBe(pid); expect((await twice(`http://127.0.0.1:${still.address().port}/`)).done).toHaveLength(2); }, 60000);
test('AI down: no result, quickly, and no waiting about', async () => { down = true; const t = Date.now(); const v = await race(); down = false; expect(v.result).toBe('no-ai'); expect(Date.now() - t).toBeLessThan(20000); expect(races.summary().totals.races).toBe(2); }, 60000);
