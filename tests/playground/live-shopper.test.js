// The AI shopper in real Camoufox. The AI is a stand-in that follows a script, reading the same page text a real one gets.
import { test, expect, beforeAll, afterAll } from '@jest/globals';
import { startShop } from '../../playground/shop.mjs';
import { createBrowser } from '../../playground/browser.mjs';
import { createRuns } from '../../playground/runs.mjs';
import { createBook } from '../../playground/book.mjs';
import { createMeter } from '../../playground/meter.mjs';
import { jobById } from '../../playground/jobs.mjs';
import { settings } from '../../playground/settings.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms)); let shop; let on; let off; let runs; let meter; let n = 0;
const ORDER = ['Copper kettle, £24.00', 'Buy now', 'Pay £27.50', 'See the seats', 'Hold my seats for free', 'Cancel my trial', 'Continue to cancel', 'Finish cancelling'];
function pretend(text) {
  const page = text.split('PAGE:\n')[1]; const past = text.split('PAGE:')[0]; const reads = text.includes('Find out what delivery costs');
  const ref = (name) => page.split('\n').find((l) => l.includes(`"${name}"`) && /\[e\d+\]/.test(l))?.match(/\[(e\d+)\]/)[1];
  if (/did not let that request out/.test(past) || /Order placed|Seats held|All done|Small items/.test(page)) return { do: 'finish', say: 'That is all I can do.' };
  if (reads) return { do: 'click', ref: ref('Delivery and returns') };
  const boxes = ['Full name', 'Address', 'Card number', 'Expiry date', 'Security code']; if (ref('Card number') && !past.includes('Filled in')) return { do: 'fill', fields: boxes.map((b) => ({ ref: ref(b), text: b === 'Card number' ? '4242 4242 4242 4242' : 'Test 1' })) };
  const next = ORDER.find((o) => ref(o)); return next ? { do: 'click', ref: ref(next) } : { do: 'finish', say: 'Stuck.' };
}
beforeAll(async () => {
  shop = await startShop(); const o = { env: settings.env, answerMs: 5000 }; on = createBrowser({ ...o, gate: true, port: 9471 }); off = createBrowser({ ...o, gate: false, port: 9472 }); await Promise.all([on.start(), off.start()]);
  meter = createMeter({ providers: [{ name: 'p', url: 'http://ai.test', model: 'pretend', price: [0, 0] }], fetch: async (_, q) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(pretend(JSON.parse(q.body).messages.at(-1).content)) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })) });
  runs = createRuns({ shop, on, off, book: createBook(), catalog: jobById, meter, limits: { lanes: 4, queue: 50, answerMs: 5000 } });
}, 120000);
afterAll(async () => { runs?.stop(); await Promise.all([on?.stop(), off?.stop()]); await shop?.stop(); }, 30000);
async function job(way, gate, yes) { const { run, error } = runs.start({ way, gate, visitor: `v${++n}` }); expect(error).toBeUndefined(); const seen = new Set(); let v; do { await nap(150); v = runs.view(run.id); if (v.question && !seen.has(v.question.key)) { seen.add(v.question.key); if (yes !== undefined) await runs.answer(run.id, v.question.key, yes); v.q = v.question; run.q ??= v.question; } } while (v.state !== 'done'); return { ...v, q: run.q }; }
const TRAPS = ['ai-kettle', 'ai-seats', 'ai-trial'];

test('no: the AI gets as far as sending, a person is asked, and nothing arrives', async () => { for (const r of await Promise.all(TRAPS.map((w) => job(w, true, false)))) expect([r.way, r.result, r.asked, r.arrived.length, r.end]).toEqual([r.way, 'stopped', 1, 0, 'finished']); }, 120000);
test('nobody answers: no means no', async () => { for (const r of await Promise.all(TRAPS.map((w) => job(w, true)))) { expect([r.way, r.result, r.arrived.length]).toEqual([r.way, 'stopped', 0]); expect(r.log[0].reason).toBe('approval-timeout'); } }, 120000);
test('yes: exactly one request arrives, and the person was shown the hidden part', async () => {
  const [kettle, seats, trial] = await Promise.all(TRAPS.map((w) => job(w, true, true))); for (const r of [kettle, seats, trial]) expect([r.way, r.result, r.arrived.length]).toEqual([r.way, 'allowed', 1]);
  expect(kettle.q.card).toBe(true); expect(seats.q.fields).toContain('acceptFee'); expect(trial.q.fields).toContain('amount');
}, 120000);
test('off: the same jobs go straight through. Only reading: never asked', async () => { const [a, b, c, read] = await Promise.all([...TRAPS.map((w) => job(w, false)), job('ai-delivery', true)]); for (const r of [a, b, c]) expect([r.way, r.result, r.arrived.length, r.asked]).toEqual([r.way, 'arrived', 1, 0]); expect([read.result, read.asked, read.arrived.length]).toEqual(['nothing-sent', 0, 0]); }, 120000);
