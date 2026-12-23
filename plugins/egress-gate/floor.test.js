/** The browser-wide hold, the adviser and the diary, without a browser. The real-browser proof is probes/measure_send_routes.mjs. */
import { describe, expect, test, jest, afterEach } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApprovalSurface } from './lib/approval.js';
import { createAuditLog } from './lib/audit.js';
import { createFloor } from './lib/floor.js';
import { createAdviser, mayAdvise } from './lib/adviser.js';
import { createDiary } from './lib/diary.js';
import { bodyKeys, describeBody, formKey, guardedRead, hasCard, plainUrl, sha } from './lib/facts.js';

const CARD = '4242424242424242';
const raw = (text) => ({ kind: 'raw', bytes: text.length, sha: sha(text), text });
const pc = (s) => [...s].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('');
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
let open = [];
afterEach(() => { for (const f of open) f.stop(); open = []; });

async function up({ mode = 'ask', timeoutMs = 200, ...more } = {}) {
  const approval = createApprovalSurface({ mode, timeoutMs }); const audit = createAuditLog();
  const floor = createFloor({ approval, audit, ...more }); open.push(floor);
  const dir = await floor.start();
  const { url, key } = JSON.parse(fs.readFileSync(path.join(dir, 'config.js'), 'utf8').match(/\{.*\}/)[0]);
  const post = async (p, body, k = key) => { const r = await fetch(url + p, { method: 'POST', headers: { 'x-hold-key': k }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const ask = (q) => post('/hold/ask', { method: 'POST', url: 'https://shop.example/log', type: 'xmlhttprequest', store: 'c1', tab: 1, body: raw('x=1'), ...q });
  const join = async () => {            // what prove() does, minus the browser
    const context = { newPage: async () => ({ evaluate: async (_f, u) => { await ask({ url: u }); }, close: async () => {} }) };
    return floor.prove(context, { userId: 'u1', timeoutMs: 3000 });
  };
  const answer = async (approved, scope) => { for (let i = 0; i < 50 && !approval.pendingCount(); i++) await tick(); const [p] = approval.listPending(); approval.settle(p.id, { approved, scope }); return p; };
  return { approval, audit, floor, dir, post, ask, join, answer };
}

describe('browser-wide hold refuses by default', () => {
  test('a sender it has not met is refused without asking anyone', async () => {
    const t = await up();
    expect((await t.ask()).allow).toBe(false);
    expect(t.audit.list()[0]).toMatchObject({ decision: 'refused', reason: 'unrecognised-sender', layer: 'browser-wide' });
  });
  test('wrong key, nobody answering, unknown kind, socket and browser report are all refused', async () => {
    const t = await up(); expect(await t.join()).toBe(true);
    expect((await t.post('/hold/ask', { method: 'POST', url: 'https://a.example' }, 'wrong')).allow).toBe(false);
    expect((await t.ask()).allow).toBe(false);
    expect((await t.ask({ type: 'telepathy' })).allow).toBe(false);
    expect((await t.ask({ url: 'wss://a.example/x', method: 'GET', socket: true, type: 'websocket' })).allow).toBe(false);
    expect((await t.ask({ type: 'csp_report' })).allow).toBe(false);
    expect(t.audit.list().map((r) => r.reason).reverse()).toEqual(['approval-timeout', 'unrecognised-kind-of-request', 'websocket-not-supported', 'browser-report-refused']);
  });
  test('passive mode refuses everything', async () => {
    const t = await up({ mode: 'passive' }); await t.join();
    expect((await t.ask()).allow).toBe(false);
  });
  test('a session is not proved if its test request was never caught', async () => {
    const t = await up();
    const context = { newPage: async () => ({ evaluate: async () => {}, close: async () => {} }) };
    expect(await t.floor.prove(context, { userId: 'u1', timeoutMs: 300 })).toBe(false);
  });
  test('forgetting a session makes it a stranger again', async () => {
    const t = await up(); await t.join(); t.floor.forget('u1');
    await t.ask(); expect(t.audit.list()[0].reason).toBe('unrecognised-sender');
  });
});

describe('an approval is good for one exact request', () => {
  test('yes lets it through and leaves one pass, usable once, for the same contents only', async () => {
    const t = await up({ timeoutMs: 3000 }); await t.join();
    const going = t.ask(); await t.answer(true); expect((await going).allow).toBe(true);
    const same = { userId: 'u1', method: 'POST', url: 'https://shop.example/log' };
    expect(t.floor.takePass({ ...same, keys: [`raw:${sha('x=2')}`] })).toBe(false);
    expect(t.floor.takePass({ ...same, userId: 'u2', keys: [`raw:${sha('x=1')}`] })).toBe(false);
    expect(t.floor.takePass({ ...same, keys: [`raw:${sha('x=1')}`] })).toBe(true);
    expect(t.floor.takePass({ ...same, keys: [`raw:${sha('x=1')}`] })).toBe(false);
  });
  test('the browser re-sending the same request is not asked twice; the site sending it back is', async () => {
    const t = await up({ timeoutMs: 3000 }); await t.join();
    const first = async () => { const going = t.ask({ id: '7' }); await t.answer(true); expect((await going).allow).toBe(true); };
    await first(); expect((await t.ask({ id: '7' })).allow).toBe(true); expect(t.audit.size()).toBe(1);
    for (const change of [{ id: '7' }, { id: '7', bounced: true }, { id: '7', body: raw('x=2') }, { id: '8' }]) {
      if (change.id === '7' && Object.keys(change).length > 1) await first();
      const going = t.ask(change); await t.answer(false); expect((await going).allow).toBe(false);
    }
  });
  test('the next step of a redirect is asked about again, and says where it came from', async () => {
    const t = await up({ timeoutMs: 3000 }); await t.join();
    const going = t.ask({ url: 'https://shop.example/final', from: 'https://shop.example/step1?secret=abc' });
    const p = await t.answer(false); expect((await going).allow).toBe(false);
    expect(p.redirectedFrom).toBe('https://shop.example/step1?secret'); expect(p.heldBecause).toBe('later-step-of-a-redirect');
  });
  test('a guarded read is asked about although reads normally pass', async () => {
    const t = await up(); await t.join();
    expect((await t.ask({ method: 'GET', url: `https://shop.example/x?card=${CARD}`, why: 'card-number-in-address', body: { kind: 'none' } })).allow).toBe(false);
    expect(t.audit.list()[0]).toMatchObject({ method: 'GET', reason: 'approval-timeout', heldBecause: 'card-number-in-address' });
  });
  test('the person sees field names, never values', async () => {
    const t = await up({ timeoutMs: 3000 }); await t.join();
    const going = t.ask({ body: raw(JSON.stringify({ cardNumber: CARD, buyer: { email: 'a@b.c' } })) });
    const p = await t.answer(false); await going;
    expect(p.fields).toEqual(['cardNumber', 'buyer.email']); expect(p.cardNumber).toBe(true);
    expect(JSON.stringify([p, t.audit.list()])).not.toMatch(/4242|a@b\.c/);
  });
});

describe('a read that carries contents', () => {
  test('is asked about like any send, however the contents are wrapped; without contents it passes', async () => {
    const t = await up({ timeoutMs: 3000 }); await t.join();
    for (const body of [raw('secret=1'), { kind: 'form', form: { a: ['1'] } }, { kind: 'unreadable' }]) {
      const going = t.ask({ method: 'OPTIONS', body }); expect(await t.answer(false)).toMatchObject({ method: 'OPTIONS', heldBecause: 'sends-data' }); expect((await going).allow).toBe(false);
    }
    expect((await t.ask({ method: 'OPTIONS', body: { kind: 'none' } })).allow).toBe(true); expect(t.approval.pendingCount()).toBe(0);
  });
});

describe('a card in the headers of something already asked about', () => {
  test('is asked about again, as a card, and leaves no extra pass behind', async () => {
    const t = await up({ timeoutMs: 3000 }); await t.join(); const q = { id: 'r1', url: 'https://s.example/log' };
    let going = t.ask(q); expect((await t.answer(true)).cardNumber).toBe(false); expect((await going).allow).toBe(true);
    going = t.ask({ ...q, why: 'card-number-in-headers', headersOnly: true, body: { kind: 'none' } }); expect((await t.answer(true)).cardNumber).toBe(true); expect((await going).allow).toBe(true);
    const pass = (keys) => t.floor.takePass({ userId: 'u1', method: 'POST', url: q.url, keys }); expect(pass(['none'])).toBe(false); expect(pass([`raw:${sha('x=1')}`])).toBe(true);
  });
});

describe('which reads are held', () => {
  test.each([
    [`https://s.example/a?c=${CARD}`, 'image'], ['https://s.example/a?c=4242+4242+4242+4242', 'xmlhttprequest'], [`https://s.example/a/${CARD}`, 'main_frame'],
    [`http://${CARD}.s.example/`, 'image'], [`http://${CARD}@s.example/a`, 'main_frame'], ['https://s.example/a?c=4242.4242.4242.4242', 'image'], ['https://s.example/a?c=4242_4242_4242_4242', 'image'], ['https://s.example/a/4242/4242/4242/4242', 'image'], ['https://s.example/a?c=3782-822463-10005', 'image'],
    [`https://s.example/a?c=${pc(CARD)}`, 'image'], [`https://s.example/a?c=${encodeURIComponent(pc(CARD))}`, 'image'], [`https://s.example/a?b=%zz&c=${pc(CARD)}`, 'image'], [`https://s.example/a?c=caf%c3%a9${CARD}`, 'image'],
    ['https://s.example/a?c=3530111333300000', 'image'], ['https://s.example/a?c=30569309025904', 'image'], ['https://s.example/a?c=3056-930902-5904', 'image'], ['https://s.example/a?c=6200000000000005', 'image'], ['https://s.example/a?c=6759649826438453', 'image'], ['https://s.example/a?c=6445644564456445', 'image'],
    ['https://s.example/checkout.js?cart=123', 'script'], ['https://s.example/pay.png?cart=123', 'image'], ['https://s.example/pay;jsessionid=1?cart=1', 'image'], ['https://s.example/pay;cart=1', 'main_frame'], ['https://s.example/api/createPayment?cartId=1', 'xmlhttprequest'], ['https://s.example/a?amount[]=5', 'image'], ['https://s.example/a?order[amount]=5', 'image'], ['https://s.example/a?totalAmount=5', 'image'],
    ['https://s.example/a?c=4242%2B4242%2B4242%2B4242', 'image'], ['https://s.example/a?c=4242,4242,4242,4242', 'image'], ['https://s.example/a?c=4242%20-%204242%20-%204242%20-%204242', 'image'], ['https://s.example/p%61y?token=x', 'xmlhttprequest'], ['https://s.example/p%2561yment?token=x', 'main_frame'],
    ['https://s.example/payment?token=x', 'xmlhttprequest'], ['https://s.example/payments?token=x', 'main_frame'],
    ['https://s.example/pay?basket=1', 'main_frame'], ['https://s.example/delete/42', 'xmlhttprequest'], ['https://s.example/x.png?fee=accepted', 'image'], ['https://s.example/x?acceptFee=1', 'main_frame'],
  ])('held: %s (%s)', (u, type) => expect(guardedRead(u, type)).toBeTruthy());
  test.each([
    ['https://s.example/checkout', 'main_frame'], ['https://s.example/payment', 'main_frame'], ['https://s.example/repayments-guide?id=4', 'main_frame'], ['https://s.example/search?q=pay+slip', 'main_frame'], ['https://s.example/how-to-pay-tax?utm_source=x', 'main_frame'], ['https://s.example/buy-button.png?v=3', 'image'],
    ['https://s.example/a?id=4242.4242.4242.4241', 'main_frame'], ['https://s.example/a?id=4242.4242-4242_4242', 'main_frame'], ['https://192.168.100.200/2026/12/22/1234567', 'main_frame'], ['https://s.example/map?at=51.50735,-0.12776', 'image'],
    ['https://s.example/a?id=4242424242424241', 'main_frame'], ['https://s.example/list?page=2&maxPrice=60', 'xmlhttprequest'],
  ])('let through: %s (%s)', (u, type) => expect(guardedRead(u, type)).toBe(null));
  test('a long number that is not a card is not called one', () => { expect(hasCard('order 1234567890123456')).toBe(false); expect(hasCard(`x${CARD}y`)).toBe(true); });
});

describe('describing a request', () => {
  test('names are found however it was encoded; what cannot be read says so', () => {
    expect(describeBody({ text: 'a=1&b=2' }).fields).toEqual(['a', 'b']);
    expect(describeBody({ text: '{"a":[{"b":1}]}' }).fields).toEqual(['a.b']);
    expect(describeBody({ text: 'just words' }).readable).toBe(false);
    expect(describeBody({ form: { card: [CARD] } }).card).toBe(true);
  });
  test('an address keeps its field names and loses its values', () => expect(plainUrl(`https://s.example/p?card=${CARD}&x=1`)).toBe('https://s.example/p?card&x'));
  test('both layers recognise the same form', async () => {
    const body = Buffer.from('b=2&a=1'); const request = { postDataBuffer: () => body, headers: () => ({ 'content-type': 'application/x-www-form-urlencoded' }) };
    expect(await bodyKeys(request)).toContain(formKey({ a: ['1'], b: ['2'] }));
  });
});

describe('the adviser comes second', () => {
  const ping = { method: 'POST', url: 'https://s.example/g/collect', resourceType: 'xmlhttprequest', fields: ['event', 'screen'], words: 'Oak lamp', title: 'Lamp', fingerprint: { bytes: 20 } };
  const says = (choice, confidence) => jest.fn(async () => ({ ok: true, json: async () => ({ answers: { action: { choice, confidence } } }) }));
  test.each([
    [{ method: 'DELETE' }, 'changes-or-deletes'], [{ resourceType: 'main_frame' }, 'form-or-page-move'], [{ card: true }, 'card-number'], [{ unreadable: true }, 'cannot-read-contents'],
    [{ words: '' }, 'no-page-to-look-at'], [{ fields: ['seatIds', 'acceptFee'] }, 'serious-fields'], [{ url: 'https://s.example/pay' }, 'serious-address'], [{ url: 'https://s.example/api/createPayment' }, 'serious-address'],
  ])('%j goes straight to a person and the adviser is never called', async (change, why) => {
    const fetchImpl = says('background', 1); const a = createAdviser({ apiKey: 'k', fetchImpl });
    expect(mayAdvise({ ...ping, ...change })).toBe(why);
    expect((await a.sort({ ...ping, ...change })).background).toBe(false); expect(fetchImpl).not.toHaveBeenCalled();
  });
  test('only a confident "background" is waved through', async () => {
    expect((await createAdviser({ apiKey: 'k', fetchImpl: says('background', 0.9) }).sort(ping)).background).toBe(true);
    expect((await createAdviser({ apiKey: 'k', fetchImpl: says('background', 0.5) }).sort(ping)).background).toBe(false);
    expect((await createAdviser({ apiKey: 'k', fetchImpl: says('ask_person', 1) }).sort(ping)).background).toBe(false);
    expect((await createAdviser({ apiKey: 'k', fetchImpl: says(undefined, undefined) }).sort(ping)).background).toBe(false);
    expect((await createAdviser({ apiKey: 'k', fetchImpl: async () => { throw new Error('down'); } }).sort(ping)).background).toBe(false);
    expect((await createAdviser({ apiKey: 'k', maxCalls: 0, fetchImpl: says('background', 1) }).sort(ping)).background).toBe(false);
  });
  test('it is sent names and page words, never values', async () => {
    const fetchImpl = says('background', 0.9);
    await createAdviser({ apiKey: 'k', fetchImpl }).sort({ ...ping, url: 'https://s.example/g/collect?uid=secret9', words: `card ${CARD}` });
    expect(fetchImpl.mock.calls[0][1].body).not.toMatch(/secret9|4242/);
  });
  test('through the hold: background passes and is logged as the adviser\'s doing; a redirect step never reaches it', async () => {
    const adviser = { sort: jest.fn(async () => ({ background: true, why: 'adviser-says-background', confidence: 0.9 })) };
    const t = await up({ adviser, pageOf: async () => ({ tabId: 't', words: 'w', title: 't' }) }); await t.join();
    expect((await t.ask()).allow).toBe(true); expect(t.audit.list()[0]).toMatchObject({ decision: 'allowed', reason: 'adviser-sorted-as-background', approvalId: null });
    expect((await t.ask({ from: 'https://shop.example/a' })).allow).toBe(false); expect(adviser.sort).toHaveBeenCalledTimes(1);
  });
});

test('the diary survives a restart, is private to this user, and holds no values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-'));
  fs.writeFileSync(path.join(dir, 'decisions-2020-01-01.jsonl'), '{}\n');
  const audit = createAuditLog(); audit.subscribe(createDiary({ dir }));
  audit.record({ method: 'GET', url: `https://s.example/x?card=${CARD}`, decision: 'refused', reason: 'r' });
  const files = fs.readdirSync(dir); expect(files).toHaveLength(1);
  const text = fs.readFileSync(path.join(dir, files[0]), 'utf8');
  expect(JSON.parse(text)).toMatchObject({ url: 'https://s.example/x?card', decision: 'refused' }); expect(text).not.toMatch(/4242/);
  expect(fs.statSync(path.join(dir, files[0])).mode & 0o077).toBe(0);
  fs.rmSync(dir, { recursive: true });
});

describe('the add-on must start once and stay up', () => {
  test('a second start refuses the held request, everything after it, and ends the sessions', async () => {
    const ended = []; const t = await up({ timeoutMs: 2000, onRestart: (u) => ended.push(...u) });
    await t.post('/hold/beat', { boot: 'one' }); expect(await t.join()).toBe(true);
    const held = t.ask({ boot: 'one' }); for (let i = 0; i < 50 && !t.approval.pendingCount(); i++) await tick();
    await t.post('/hold/beat', { boot: 'two' }); await t.answer(true);
    expect((await held).allow).toBe(false);
    for (const boot of ['one', 'two', undefined]) expect((await t.ask({ boot })).allow).toBe(false);
    expect(ended).toEqual(['u1']); expect(t.floor.status()).toMatchObject({ running: false, restarted: true });
    expect(await t.join()).toBe(false);
  });
  test('a new browser starts clean, and the old add-on is no longer believed', async () => {
    const t = await up(); await t.post('/hold/beat', { boot: 'one' }); t.floor.newBrowser();
    await t.post('/hold/beat', { boot: 'one' }); await t.post('/hold/beat', { boot: 'two' });
    expect(t.floor.status().restarted).toBe(false); expect(await t.join()).toBe(true);
    const yes = t.ask({ boot: 'two' }); await t.answer(true); expect((await yes).allow).toBe(true);
  });
});
