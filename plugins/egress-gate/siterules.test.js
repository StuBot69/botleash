/** The person's rules per site, and failing closed when anything can't be read. */
import { describe, expect, test, afterEach, jest } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRules } from './lib/siterules.js';
import { createApprovalSurface } from './lib/approval.js';
import { createAuditLog } from './lib/audit.js';
import { createFloor } from './lib/floor.js';
import { loadPlugins } from '../../lib/plugins.js';
import { register } from './index.js';

describe('reading the rules', () => {
  test('nothing written means nothing changes', () => { for (const r of [undefined, null, {}, { neverPay: [], askNewSites: false }]) expect(parseRules(r).any).toBe(false); });
  test('sites are understood the way people write them', () => {
    const r = parseRules({ neverPay: ['https://www.Shop.example/', '*.play.example'] });
    for (const u of ['https://shop.example/x', 'http://www.shop.example', 'https://pay.shop.example/', 'https://play.example/']) expect(r.neverPayHere(u)).toBe(true);
    for (const u of ['https://notshop.example/', 'https://shop.example.evil.example/', null, 'nonsense']) expect(r.neverPayHere(u)).toBe(false);
  });
  test.each([[{ neverpay: [] }, /neverpay/], [{ neverPay: 'shop.example' }, /list of sites/], [{ neverPay: [7] }, /should be a site/], [{ neverPay: ['com'] }, /not a site/], [{ neverPay: ['shop.example/pay'] }, /names a page/], [{ askNewSites: 'yes' }, /true or false/], [[], /should look like/], ['x', /should look like/]])('%j is refused, not skipped', (raw, says) => { expect(() => parseRules(raw)).toThrow(says); });
});

let open = []; afterEach(() => { for (const f of open) f.stop(); open = []; });
async function up(rules, more = {}) {
  const approval = createApprovalSurface({ timeoutMs: 3000 }); const audit = createAuditLog(); const read = [];
  const floor = createFloor({ approval, audit, rules: parseRules(rules), onRead: (r) => read.push(r), ...more }); open.push(floor); const dir = await floor.start();
  const { url, key } = JSON.parse(fs.readFileSync(path.join(dir, 'config.js'), 'utf8').match(/\{.*\}/)[0]); let n = 0;
  const ask = async (q) => (await (await fetch(`${url}/hold/ask`, { method: 'POST', headers: { 'x-hold-key': key }, body: JSON.stringify({ method: 'GET', type: 'main_frame', store: 'c1', tab: 1, id: `r${n++}`, body: { kind: 'none' }, ...q }) })).json()).allow;
  const proved = await floor.prove({ newPage: async () => ({ evaluate: async (_f, u) => { await ask({ method: 'POST', type: 'xmlhttprequest', url: u }); }, close: async () => {} }) }, { userId: 'u1', timeoutMs: 3000 });
  const say = async (approved, scope) => { for (let i = 0; i < 100; i++) { const [p] = approval.listPending(); if (p) { approval.settle(p.id, { approved, scope }); return p; } await new Promise((r) => setTimeout(r, 10)); } throw new Error('nobody was asked'); };
  return { approval, audit, ask, say, read, proved };
}
const json = (o) => ({ kind: 'raw', bytes: 1, sha: JSON.stringify(o), text: JSON.stringify(o) });

describe('never pay on this site', () => {
  const RULE = { neverPay: ['shop.example'] }; const post = (url, o, more) => ({ method: 'POST', type: 'xmlhttprequest', url, body: json(o), ...more });
  test('what looks like a payment is refused without asking, wherever it is sent from that site', async () => {
    const t = await up(RULE);
    for (const q of [post('https://shop.example/x', { cardNumber: '4242424242424242' }), post('https://shop.example/pay', { a: 1 }), post('https://shop.example/x', { token: 'tok_9' }), post('https://bank.example/t', { amount: 10 }, { page: 'https://www.shop.example/basket' }), post('https://bank.example/t', { sortCode: '000000' }, { from: 'https://shop.example/go' }), { url: 'https://shop.example/seats?fee=accepted', why: 'commitment-in-address' }]) expect(await t.ask(q)).toBe(false);
    expect(t.audit.list().map((r) => r.reason)).toEqual(Array(6).fill('your-rule-never-pay-here')); expect(t.approval.pendingCount()).toBe(0);
  });
  test('anything else there is still asked about, with a warning, even if the adviser would wave it through', async () => {
    const t = await up(RULE, { adviser: { sort: async () => ({ background: true }) } }); const g = t.ask(post('https://shop.example/log', { s: [4, 5], ok: true })); expect((await t.say(false)).neverPay).toBe(true); expect(await g).toBe(false);
  });
  test('an earlier yes does not get round the rule, and other sites are asked about as before', async () => {
    const t = await up(RULE); const g = t.ask(post('https://other.example/pay', { amount: 1 })); const p = await t.say(true, 'session'); expect(p.neverPay).toBe(false); expect(await g).toBe(true);
    expect(await t.ask(post('https://other.example/pay', { amount: 1 }, { page: 'https://shop.example/' }))).toBe(false);
  });
});

describe('always ask on a new site', () => {
  const RULE = { askNewSites: true, approvedSites: ['known.example'] };
  test('a yes for the session to opening a site does not cover a card number sent to that same address later', async () => {
    const t = await up(RULE); const url = 'https://shop.example/'; let g = t.ask({ url }); expect((await t.say(true, 'session')).newSite).toBe('shop.example'); expect(await g).toBe(true);
    expect(await t.ask({ url })).toBe(true); // still not asked again about the site
    g = t.ask({ url, type: 'xmlhttprequest', why: 'card-number-in-headers', headersOnly: true }); expect((await t.say(false)).cardNumber).toBe(true); expect(await g).toBe(false);
  });
  test('asks once for a site, then not again this session; approved sites are not asked about', async () => {
    const t = await up(RULE); expect(t.proved).toBe(true); expect(await t.ask({ url: 'https://news.known.example/a' })).toBe(true); expect(t.read).toHaveLength(1);
    const g = t.ask({ url: 'https://new.example/a' }); expect(await t.say(true, 'session')).toMatchObject({ newSite: 'new.example', heldBecause: 'new-site' }); expect(await g).toBe(true);
    expect(await t.ask({ url: 'https://www.new.example/b' })).toBe(true); expect(t.approval.pendingCount()).toBe(0);
  });
  test('"yes once" is this page, including its own redirects, but not a redirect to somewhere else', async () => {
    const t = await up(RULE); let g = t.ask({ url: 'http://new.example/', id: 'a' }); await t.say(true); expect(await g).toBe(true); expect(await t.ask({ url: 'https://www.new.example/', id: 'a', bounced: true })).toBe(true);
    g = t.ask({ url: 'https://elsewhere.example/', id: 'a', bounced: true }); expect((await t.say(false)).newSite).toBe('elsewhere.example'); expect(await g).toBe(false);
    g = t.ask({ url: 'https://new.example/2', id: 'b' }); await t.say(false); expect(await g).toBe(false);
  });
  test('pictures, scripts, fonts and frames from other places are not "new sites"', async () => { const t = await up(RULE); for (const type of ['image', 'script', 'font', 'stylesheet', 'sub_frame', 'xmlhttprequest']) expect(await t.ask({ url: 'https://cdn.example/x', type })).toBe(true); expect(t.approval.pendingCount()).toBe(0); });
  test('a yes to the site, or listing it, lets nothing else through', async () => {
    const t = await up(RULE); let g = t.ask({ url: 'https://new.example/' }); await t.say(true, 'session'); await g;
    for (const url of ['https://new.example/pay', 'https://known.example/pay']) { g = t.ask({ url, method: 'POST', body: json({ a: 1 }) }); expect((await t.say(false)).heldBecause).toBe('sends-data'); expect(await g).toBe(false); }
    g = t.ask({ url: 'https://known.example/x?fee=accepted', why: 'commitment-in-address' }); await t.say(false); expect(await g).toBe(false);
  });
});

describe('when anything can not be read, nothing gets a browser', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-'));
  function server() { const on = {}; const routes = {}; const gone = []; return { on, routes, gone, app: { get: (p, ...h) => { routes[p] = h.at(-1); }, post() {}, delete() {} }, ctx: { events: { on: (e, f) => { (on[e] ??= []).push(f); } }, log: jest.fn(), config: {}, sessions: new Map(), auth: () => () => {}, destroySession: async (u) => { gone.push(u); } } }; }
  const locked = async (s, says) => {
    await expect(Promise.all(s.on['session:created'].map((f) => f({ userId: 'u1' })))).rejects.toThrow(says); expect(s.gone).toEqual(['u1']);
    const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; } }; s.routes['/egress-gate/armed']({}, res); expect(res.code).toBe(503); expect(res.body.locked).toMatch(says); expect(s.ctx.log).toHaveBeenCalledWith('error', expect.stringMatching(says), expect.anything());
  };
  test.each([[{ rules: { neverpay: ['a.example'] } }, /neverpay/], [{ detailsFile: '/no/such/file' }, /not there/], [{ rules: { askNewSites: true }, browserWide: false }, /browserWide/]])('%j', async (config, says) => { const s = server(); await register(s.app, s.ctx, config); await locked(s, says); });
  test('a settings file that does not parse no longer means default settings', async () => {
    const dir = path.join(tmp, 'plugins'); fs.mkdirSync(path.join(dir, 'egress-gate'), { recursive: true }); fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}'); // as in the real project; Jest on Node 24 needs it
    fs.writeFileSync(path.join(dir, 'egress-gate', 'index.js'), `export { register } from ${JSON.stringify(new URL('./index.js', import.meta.url).href)};`);
    const configPath = path.join(tmp, 'c.json'); fs.writeFileSync(configPath, '{"plugins": {"egress-gate": {"approvals": "mac",}}}'); const s = server();
    await loadPlugins(s.app, s.ctx, { pluginsDir: dir, configPath, env: {} }); await locked(s, /settings file.*not valid JSON/);
  });
});
