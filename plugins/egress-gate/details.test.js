/** Holding addresses that carry the person's own details, without a browser. All details here are made up. */
import { describe, expect, test, afterEach } from '@jest/globals';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileDetails, createDetails, readDetails } from './lib/details.js';
import { createApprovalSurface } from './lib/approval.js';
import { createAuditLog } from './lib/audit.js';
import { createFloor } from './lib/floor.js';
import { createDiary } from './lib/diary.js';
import { describe as popup } from './lib/asker.js';
import { parseRules } from './lib/siterules.js';

const MINE = { email: ['sam@example.com'], phone: ['07700 900123'], postcode: ['ZZ99 9ZZ'], address: ['1 Example Street, Exampletown'], name: ['Sam Example'] };
const d = createDetails(compileDetails(MINE));
const b64 = (s) => Buffer.from(s).toString('base64'); const at = (q) => `https://t.test/p.gif?${q}`;
const EMAIL = 'email address'; const PHONE = 'phone number'; const POST = 'postcode'; const HOME = 'home address'; const NAME = 'name';

describe('finds a detail however it is commonly written', () => {
  test.each([
    ['plain', at('e=sam@example.com'), EMAIL], ['capitals', at('e=SAM@Example.COM'), EMAIL], ['encoded', at('e=sam%40example.com'), EMAIL],
    ['encoded twice', at('e=sam%2540example.com'), EMAIL], ['every letter encoded', at(`e=${[...'sam@example.com'].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('')}`), EMAIL],
    ['in the path', 'https://t.test/u/sam@example.com/x.png', EMAIL], ['in the site name', 'https://sam.example.com.t.test/x', EMAIL], ['after a #', 'https://t.test/#sam@example.com', EMAIL],
    ['with a +tag', at('e=sam%2Bshop@example.com'), EMAIL], ['spelled out', at('e=sam+at+example+dot+com'), EMAIL], ['punctuation removed', at('e=samexamplecom'), EMAIL], ['split over two fields', at('user=sam&domain=example.com'), EMAIL],
    ['base64', at(`d=${b64('sam@example.com')}`), EMAIL], ['base64 inside JSON', at(`d=${encodeURIComponent(b64('{"id":7,"mail":"sam@example.com"}'))}`), EMAIL], ['base64 in the path', `https://t.test/v1/${b64('sam@example.com')}/x`, EMAIL],
    ['base64url', at(`d=${Buffer.from('??>>sam@example.com??>>').toString('base64url')}`), EMAIL], ['base64 twice', at(`d=${b64(b64('sam@example.com'))}`), EMAIL], ['hex', at(`d=${Buffer.from('sam@example.com').toString('hex')}`), EMAIL],
    ...['md5', 'sha1', 'sha256'].map((h) => [`${h} fingerprint`, at(`em=${createHash(h).update('sam@example.com').digest('hex')}`), EMAIL]),
    ['phone', at('t=07700900123'), PHONE], ['phone, + for spaces', at('t=07700+900+123'), PHONE], ['phone, +44', at('t=%2B447700900123'), PHONE], ['phone, +44 (0)', at('t=%2B44%20(0)7700-900-123'), PHONE], ['phone, 0044', at('t=00447700900123'), PHONE],
    ['phone fingerprint', at(`ph=${createHash('sha256').update('447700900123').digest('hex')}`), PHONE],
    ['postcode', at('pc=ZZ999ZZ'), POST], ['postcode with +', at('pc=zz99+9zz'), POST], ['postcode with %20', at('pc=zz99%209zz'), POST], ['postcode in a path', 'https://t.test/area/zz99-9zz', POST],
    ['address', at('a=1+Example+Street'), HOME], ['address, short form', at('a=1%20example%20st'), HOME], ['address over two fields', at('number=1&street=Example+Street'), HOME],
    ['name', at('n=Sam+Example'), NAME], ['name backwards', at('n=EXAMPLE,+Sam'), NAME], ['name over two fields', at('last=example&city=x&first=sam'), NAME], ['accents', createDetails(compileDetails({ name: 'Zoë Quént' })) && at('n=Sam%20Example'), NAME],
  ])('%s', (_n, url, kind) => { expect(d.find(url)).toContain(kind); });
  test('accents match either way', () => { const z = createDetails(compileDetails({ name: 'Zoë Quént' })); expect(z.find(at('n=zoe+quent'))).toEqual([NAME]); expect(z.find(at(`n=${encodeURIComponent('ZOË QUÉNT')}`))).toEqual([NAME]); });
  test('wrapped in more layers than any honest address is treated as carrying something', () => { let s = '@'; for (let i = 0; i < 20; i++) s = encodeURIComponent(s); expect(d.find(at(`e=${s}`))).toEqual(['something wrapped too deeply to check']); });
});

describe('leaves ordinary addresses alone', () => {
  test.each([
    'https://shop.example/lamps/oak?colour=brown&page=2', 'https://cdn.example/a/b/1766400000123/app.7700900.js?v=170000123', 'https://other.test/users/pam@example.com', 'https://a.example/?tel=07700900124',
    'https://a.example/11-example-street', 'https://a.example/?pc=zz999zza', 'https://a.example/samples/example', 'https://a.example/?id=9907700900123456789', `https://a.example/?j=${b64('{"screen":"1280x800","lang":"en"}')}`, 'https://a.example/%E0%A4%A',
  ])('%s', (url) => { expect(d.find(url)).toEqual([]); });
  test('KNOWN LIMITS, kept here so nobody claims otherwise', () => {
    for (const q of ['e=moc.elpmaxe@mas', 'e=fnz@rknzcyr.pbz', 'a=sam%40exa&b=mple.com', 'n=Sam', 't=900123', `e=${createHash('sha256').update('salt:sam@example.com').digest('hex')}`]) expect(d.find(at(q))).toEqual([]);
  });
});

describe('nothing written or shown contains a detail', () => {
  const urls = [at('email=sam@example.com&basket=81'), 'https://t.test/u/sam@example.com?x=1', at('sam@example.com'), 'https://sam.example.com.t.test/x', at(`d=${b64('sam@example.com')}`), at('last=example&first=sam')];
  test('addresses keep the site and lose the detail', () => {
    for (const u of urls) { const h = d.hide(u); expect(d.find(h)).toEqual([]); expect(h).toMatch(/t\.test/); }
    expect(d.hide(urls[0])).toBe('https://t.test/p.gif?email=hidden&basket=hidden');
  });
  test('records are cleaned all the way down, and other records are untouched', () => {
    const out = JSON.stringify(d.hide({ url: urls[0], list: [{ note: 'to sam@example.com' }], 'sam@example.com': 1 })); expect(out).not.toMatch(/sam/i);
    const plain = { a: [1, { b: 'x' }], c: null }; expect(d.hide(plain)).toEqual(plain);
  });
});

describe('the private file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mine-')); const file = path.join(dir, 'mine.json');
  const put = (text, mode = 0o600) => { fs.writeFileSync(file, text); fs.chmodSync(file, mode); };
  const why = (f = file, o) => { try { readDetails(f, o); } catch (e) { return e.message; } return null; };
  test('is made private if it was not', () => { put(JSON.stringify(MINE), 0o644); expect(readDetails(file).count).toBe(5); expect(fs.statSync(file).mode & 0o777).toBe(0o600); });
  test('missing, broken, unknown or useless entries stop everything, and the message never quotes the file', () => {
    expect(why(path.join(dir, 'no.json'))).toMatch(/not there/);
    for (const [text, says] of [['{"email": sam@example.com}', /not valid JSON/], ['["sam@example.com"]', /list of your details/], ['{"sam@example.com": "x"}', /heading/], ['{"email":"samexample"}', /entry 1 is not an email/], ['{"phone":["07700 900123","77"]}', /entry 2 is too short/], ['{"name":"Sam"}', /first and last/], ['{"postcode":""}', /empty/]]) {
      put(text); expect(why()).toMatch(says); expect(why()).not.toMatch(/sam|77/i);
    }
  });
  test('is refused inside the uploads folder, even through a link', () => { put(JSON.stringify(MINE)); const link = path.join(os.tmpdir(), `l-${process.pid}.json`); fs.rmSync(link, { force: true }); fs.symlinkSync(file, link); expect(why(link, { uploadsDir: dir })).toMatch(/uploads folder/); fs.rmSync(link); });
  test('an empty list is allowed and changes nothing', () => { put('{}'); const e = readDetails(file); expect([e.count, e.find(at('e=sam@example.com')), e.hide('sam@example.com')]).toEqual([0, [], 'sam@example.com']); });
});

let open = []; afterEach(() => { for (const f of open) f.stop(); open = []; });
async function up({ timeoutMs = 3000, ...more } = {}) {
  const approval = createApprovalSurface({ timeoutMs, hide: d.hide }); const audit = createAuditLog({ hide: d.hide }); const read = [];
  const floor = createFloor({ approval, audit, details: d, onRead: (r) => read.push(r), ...more }); open.push(floor); const dir = await floor.start();
  const { url, key, ...told } = JSON.parse(fs.readFileSync(path.join(dir, 'config.js'), 'utf8').match(/\{.*\}/)[0]);
  const post = async (p, body, k = key) => (await fetch(url + p, { method: 'POST', headers: { 'x-hold-key': k }, body: JSON.stringify(body) })).json();
  let n = 0; const ask = async (q) => (await post('/hold/ask', { method: 'GET', type: 'image', store: 'c1', tab: -1, id: `r${n++}`, body: { kind: 'none' }, ...q })).allow;
  await floor.prove({ newPage: async () => ({ evaluate: async (_f, u) => { await ask({ method: 'POST', url: u }); }, close: async () => {} }) }, { userId: 'u1', timeoutMs: 3000 });
  const next = async () => { for (let i = 0; i < 100; i++) { const [p] = approval.listPending(); if (p) return p; await new Promise((r) => setTimeout(r, 10)); } throw new Error('nobody was asked'); };
  const say = async (approved, scope) => { const p = await next(); approval.settle(p.id, { approved, scope }); return p; };
  return { approval, audit, floor, dir, told, post, ask, say, read };
}
const ONE = at('email=sam@example.com&n=1'); const TWO = at('email=sam@example.com&n=2');

test('a short postcode is found in base64 and hex too, and look-alikes are not', () => {
  const short = createDetails(compileDetails({ postcode: ['M1 1AE'] })); const hex = (t) => Buffer.from(t).toString('hex');
  for (const q of [b64('m11ae'), encodeURIComponent(b64('m11ae')), 'bTExYWU', hex('m11ae'), hex('M1 1AE')]) expect([q, short.find(at(`d=${q}`))]).toEqual([q, [POST]]);
  for (const q of [b64('hello'), hex('hello'), 'abcdefg', '1234567890']) expect(short.find(at(`d=${q}`))).toEqual([]);
});

describe('asking', () => {
  test('the add-on gets the patterns over the private line only: not on disk, not without the key', async () => {
    const t = await up(); expect(t.told).toEqual({ details: true, sites: false });
    for (const f of fs.readdirSync(t.dir)) expect(d.find(fs.readFileSync(path.join(t.dir, f), 'utf8').replace(/[^\w@.]+/g, ' ').slice(0, 20000))).not.toContain(EMAIL);
    expect((await t.post('/hold/setup', {})).details).toHaveLength(5); expect((await t.post('/hold/setup', {}, 'wrong')).details).toBeUndefined();
  });
  test('a picture carrying an email waits; the question names the kind and the site, never the detail', async () => {
    const t = await up(); const going = t.ask({ url: ONE }); const p = await t.say(false); expect(await going).toBe(false);
    expect(p).toMatchObject({ carries: [EMAIL, NAME], heldBecause: 'carries-your-details', method: 'GET' }); const words = popup(p);
    expect(words).toMatch(/YOUR EMAIL ADDRESS/); expect(words).toMatch(/t\.test/); expect(JSON.stringify([p, words, t.audit.list()])).not.toMatch(/sam/i);
  });
  test('a new site whose own name carries a detail is asked about without showing it', async () => {
    const t = await up({ rules: parseRules({ askNewSites: true }) }); const going = t.ask({ url: `https://sam.example.com.t.test/x`, type: 'main_frame' }); const p = await t.say(false); expect(await going).toBe(false);
    expect(p.newSite).toMatch(/t\.test$/); expect(JSON.stringify([p, popup(p)])).not.toMatch(/sam/i);
  });
  test('ten pictures at once make one question, and "this session" covers that kind to that site only', async () => {
    const t = await up(); const many = Promise.all(Array.from({ length: 10 }, (_, i) => t.ask({ url: `${ONE}${i}` })));
    await t.say(true, 'session'); expect(await many).toEqual(Array(10).fill(true)); expect(t.approval.pendingCount()).toBe(0); expect(await t.ask({ url: TWO })).toBe(true);
    for (const url of [at('email=sam@example.com&tel=07700900123'), 'https://else.test/?e=sam@example.com']) { const g = t.ask({ url }); await t.say(false); expect(await g).toBe(false); }
    t.floor.forgetYeses('u1'); const g = t.ask({ url: TWO }); await t.say(false); expect(await g).toBe(false);
  });
  test('"yes once" is one request, and its later steps on the same site; a No is not asked again straight away', async () => {
    const t = await up(); let g = t.ask({ url: ONE, id: 'a' }); await t.say(true, 'once'); expect(await g).toBe(true);
    expect(await t.ask({ url: TWO, id: 'a', bounced: true, from: ONE })).toBe(true);
    g = t.ask({ url: 'https://else.test/?e=sam@example.com', id: 'a', bounced: true, from: ONE }); expect((await t.say(false)).carries).toEqual([EMAIL, NAME]); expect(await g).toBe(false);
    g = t.ask({ url: TWO, id: 'b' }); await t.say(false); expect(await g).toBe(false); expect(await t.ask({ url: ONE, id: 'c' })).toBe(false); expect(t.audit.list()[0].reason).toBe('you-said-no-moments-ago');
  });
  test('a yes to a detail is not a yes to sending data, and the adviser is never consulted about one', async () => {
    const t = await up({ adviser: { sort: async () => ({ background: true }) } }); let g = t.ask({ url: ONE }); await t.say(true, 'session'); await g;
    g = t.ask({ method: 'POST', url: ONE, type: 'xmlhttprequest', tab: 1, body: { kind: 'raw', bytes: 1, sha: 'x', text: 'x' } }); expect((await t.say(false)).heldBecause).toBe('sends-data'); expect(await g).toBe(false);
  });
  test('nobody answers: no. A stranger: no', async () => { const t = await up({ timeoutMs: 1100 }); expect(await t.ask({ url: ONE })).toBe(false); expect(await t.ask({ url: TWO, store: 'other' })).toBe(false); });
  test('the diary holds no detail', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-')); const t = await up(); t.audit.subscribe(createDiary({ dir })); const g = t.ask({ url: 'https://t.test/u/sam@example.com' }); await t.say(true); await g;
    const text = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'); expect(text).toMatch(/email address/); expect(text).not.toMatch(/sam/i);
  });
});
