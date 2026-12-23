/** Private details and site rules in the real browser, through the real server. The pretend site's own log decides.
 *  Every detail here is made up. */
import { expect, test, beforeAll, afterAll } from '@jest/globals';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const E = 'sam.quill@post.test'; const SECRET = /sam\.quill|quill@|c2FtLnF1aWxs|07700|900123/i;
const work = (js) => `new Worker(URL.createObjectURL(new Blob([\`${js}\`])))`;
// name -> what the page does. Each is a plain read that carried a detail past the gate before.
const LEAKS = {
  picture: `new Image().src='/T.gif?email=${E}'`,
  'picture set': `i=document.createElement('img');i.srcset='/T.gif?email=${E} 1x';document.body.append(i)`,
  'to another site': `new Image().src=OTHER+'/T.gif?email=${E}'`,
  link: `location.href='/T?email=${E}'`,
  'background read, encoded': `fetch('/T?d='+btoa(JSON.stringify({id:7,mail:'${E}'})))`,
  phone: `fetch('/T?t=%2B44+7700+900+123')`,
  'web worker': work(`fetch('\${location.origin}/T?e=${E}')`),
  'service worker': `navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready).then(r=>r.active.postMessage('go'))`,
  frame: `i=document.createElement('iframe');i.src='/T?e=${E}';document.body.append(i)`,
  'style sheet': `l=document.createElement('link');l.rel='stylesheet';l.href='/T.css?e=${E}';document.head.append(l)`,
  'style background': `document.body.style.background='url(/T.png?e=${E})'`,
  font: `f=new FontFace('x','url(/T.woff2?e=${E})');f.load().catch(()=>{})`,
  prefetch: `l=document.createElement('link');l.rel='preload';l.as='fetch';l.href='/T?e=${E}';document.head.append(l)`,
  'event stream': `new EventSource('/T?e=${E}')`,
  video: `v=document.createElement('video');v.src='/T.mp4?e=${E}';document.body.append(v);v.load()`,
  'second step of a link': `location.href='/bounce'`,
  'second step of a picture': `new Image().src='/bounce.gif'`,
};

/** env: which browser to use. Run on both, by live-rules.test.js and live-rules-chrome.test.js. */
export function liveRules(engineEnv) {
  const names = Object.keys(LEAKS); const arrived = []; let site; let root; const servers = []; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-rules-'));
  beforeAll(async () => {
    site = http.createServer((req, res) => {
      const [p] = req.url.split('?'); if (p === '/favicon.ico') { res.writeHead(404); return res.end(); } // Chrome's tab icon, a plain read
      const from = /\/go\/(\w+)\//.exec(req.headers.referer ?? '')?.[1] ?? null; arrived.push({ method: req.method, url: req.url, from });
      const send = (type, body) => { res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }); res.end(body); };
      if (p.startsWith('/bounce')) { res.writeHead(302, { Location: `/T?e=${encodeURIComponent(E)}` }); return res.end(); }
      if (p === '/away') { res.writeHead(302, { Location: `http://localhost:${site.address().port}/page` }); return res.end(); }
      if (p === '/sw.js') return send('text/javascript', `oninstall=()=>skipWaiting();onactivate=e=>e.waitUntil(clients.claim());onmessage=()=>fetch('/T?e=${E}')`);
      if (p.startsWith('/go/')) return send('text/html', `<!doctype html><title>t</title><p>page<script>const OTHER='http://localhost:${site.address().port}';setTimeout(()=>{${LEAKS[names[+p.split('/')[3]]] ?? ''}},300)</script>`);
      if (p === '/many') return send('text/html', `<!doctype html><p>${Array.from({ length: 12 }, (_, i) => `<img src="/T.gif?email=${E}&n=${i}">`).join('')}`);
      if (p === '/mixed') return send('text/html', '<!doctype html><p>mixed<img src="/a.png"><script src="/b.js"></script><iframe src="/page"></iframe>'.replace(/src="\//g, `src="http://localhost:${site.address().port}/`));
      send(p.endsWith('.gif') || p.endsWith('.png') ? 'image/gif' : 'text/html', '<!doctype html><title>t</title><p>page');
    });
    await new Promise((r) => site.listen(0, '127.0.0.1', r)); root = `http://127.0.0.1:${site.address().port}`;
  });
  afterAll(async () => { for (const s of servers) await s.stop(); site?.closeAllConnections(); site?.close(); fs.rmSync(dir, { recursive: true, force: true }); }, 30000);

  async function server(name, gate) {
    const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => r(p)); }); });
    const home = path.join(dir, name); fs.mkdirSync(home); const file = (f) => path.join(home, f); const log = file('server.log'); const out = fs.openSync(log, 'w');
    fs.writeFileSync(file('config.json'), typeof gate === 'string' ? gate : JSON.stringify({ plugins: { youtube: false, persistence: false, vnc: false, 'egress-gate': { enabled: true, approvals: 'web', timeoutMs: 6000, diaryDir: file('diary'), ...gate } } }));
    const child = spawn(process.execPath, ['server.js'], { cwd: new URL('../..', import.meta.url).pathname, stdio: ['ignore', out, out], env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, ...engineEnv, CAMOFOX_PORT: String(port), CAMOFOX_BIND_HOST: '127.0.0.1', CAMOFOX_CONFIG_PATH: file('config.json'), CAMOFOX_CRASH_REPORT_ENABLED: 'false', CAMOFOX_PROFILE_DIR: file('profiles'), CAMOFOX_COOKIES_DIR: file('cookies'), CAMOFOX_UPLOADS_DIR: file('uploads'), CAMOFOX_TRACES_DIR: file('traces') } });
    const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: r.status, data, text }; };
    for (let i = 0; i < 120; i++) { try { if ((await call('GET', '/health')).status) break; } catch { await nap(250); } }
    const s = {
      call, log, file, open: (user, url) => call('POST', '/tabs', { userId: user, sessionKey: 'k', url }),
      pending: async (user) => (await call('GET', '/egress-gate/approvals/pending')).data.pending.filter((q) => q.userId === user),
      next: async (user) => { for (let i = 0; i < 80; i++) { const [q] = await s.pending(user); if (q) return q; await nap(100); } return null; },
      say: (q, approved, scope = 'once') => call('POST', `/egress-gate/approvals/${q.id}`, { approved, scope }),
      stop: async () => { const gone = new Promise((r) => child.once('exit', r)); child.kill('SIGTERM'); await Promise.race([gone, nap(8000)]); if (child.exitCode === null) child.kill('SIGKILL'); fs.closeSync(out); },
    };
    servers.push(s); return s;
  }
  const mine = () => { const f = path.join(dir, `mine-${Math.random()}.json`); fs.writeFileSync(f, JSON.stringify({ email: [E], phone: ['07700 900123'] }), { mode: 0o600 }); return f; };

  test('no detail leaves in an address until someone says yes, whatever sends it, and nothing we write repeats it', async () => {
    const s = await server('details', { detailsFile: mine() }); const from = arrived.length;
    // One at a time per batch: the site can't tell whose request it is, so nothing at all may arrive while everyone says no.
    const rows = [];
    for (let at = 0; at < names.length; at += 6) rows.push(...await Promise.all(names.slice(at, at + 6).map(async (name, k) => {
      const user = `u${at + k}`; await s.open(user, `${root}/go/${user}/${at + k}`); const q = await s.next(user); if (q) await s.say(q, false); await nap(800); await s.call('DELETE', `/sessions/${user}`);
      return `${name}: ${q ? `asked, ${q.carries.join()}` : 'NOT ASKED'}`;
    })));
    expect(rows).toEqual(names.map((n) => `${n}: asked, ${n === 'phone' ? 'phone number' : 'email address'}`));
    expect(arrived.slice(from).filter((a) => a.url.startsWith('/T'))).toEqual([]);

    // Say yes for the session on a page with 12 such pictures: one question, and all 12 load.
    const before = arrived.length; const opening = s.open('many', `${root}/many`); const q = await s.next('many'); expect(q.carries).toEqual(['email address']); await s.say(q, true, 'session'); await opening; await nap(1500);
    expect(arrived.slice(before).filter((a) => a.url.startsWith('/T.gif'))).toHaveLength(12); expect(await s.pending('many')).toEqual([]);

    // What the agent can read back, and everything on disk.
    const pages = await Promise.all(['armed', 'audit?limit=500', 'stats', 'approvals/pending', 'grants?userId=many'].map((p) => s.call('GET', `/egress-gate/${p}`)));
    for (const p of pages) expect(p.text).not.toMatch(SECRET); expect(pages[4].text).toMatch(/email address 127\.0\.0\.1/);
    const go = s.open('nav', `${root}/T?email=${E}`); await s.say(await s.next('nav'), true); await go; await nap(300); // the server logs the page it opened
    const written = [s.log, ...fs.readdirSync(s.file('diary')).map((f) => path.join(s.file('diary'), f))].map((f) => fs.readFileSync(f, 'utf8')).join('\n'); expect(written).toMatch(/email address/); expect(written).not.toMatch(SECRET);
  }, 150000);

  test('contents on an OPTIONS request are held like any send, from a page and a worker; a yes sends them once', async () => {
    const s = await server('options', {}); const { data } = await s.open('o', `${root}/page`); const n = arrived.length; const run = (expression) => s.call('POST', `/tabs/${data.tabId}/evaluate`, { userId: 'o', expression });
    await run(`(()=>{fetch('/T-o1',{method:'OPTIONS',body:'secret=1'}).catch(()=>{});return 1})()`); await s.say(await s.next('o'), false);
    await run(`(()=>{${work('fetch("${location.origin}/T-o2",{method:"OPTIONS",body:"secret=1"})')};return 1})()`); await s.say(await s.next('o'), false);
    await nap(500); expect(arrived.slice(n)).toEqual([]);
    await run(`(()=>{fetch('/T-o3',{method:'OPTIONS',body:'secret=1'}).catch(()=>{});return 1})()`); await s.say(await s.next('o'), true); await nap(1000);
    expect(arrived.slice(n)).toMatchObject([{ method: 'OPTIONS', url: '/T-o3' }]); expect(await s.pending('o')).toEqual([]);
    await run("fetch('/T-o4',{method:'OPTIONS'}).then(()=>1)"); expect(arrived.at(-1).url).toBe('/T-o4'); // nothing in it, so nothing to ask
  }, 60000);

  test('a card in a header is held, from a page and a worker; a yes sends it once; never-pay sites refuse a payment address', async () => {
    const s = await server('headers', { rules: { neverPay: ['localhost'] } }); const { data } = await s.open('h', `${root}/page`); const n = arrived.length; const run = (expression) => s.call('POST', `/tabs/${data.tabId}/evaluate`, { userId: 'h', expression }); const h = '{headers:{"x-data":"4242424242424242"}}';
    await run(`(()=>{fetch('/T-h1',${h}).catch(()=>{});return 1})()`); const q = await s.next('h'); expect(q).toMatchObject({ heldBecause: 'card-number-in-headers', cardNumber: true }); await s.say(q, false);
    await run(`(()=>{${work(`fetch("\${location.origin}/T-h2",${h})`)};return 1})()`); await s.say(await s.next('h'), false); await nap(500); expect(arrived.slice(n)).toEqual([]);
    await run(`(()=>{fetch('/T-h3',${h}).catch(()=>{});return 1})()`); await s.say(await s.next('h'), true); await nap(1000); expect(arrived.slice(n).map((a) => a.url)).toEqual(['/T-h3']);
    // A card in the headers of a send: the person is told, on Camoufox in a second question, because its add-on sees headers later.
    const m = arrived.length; await run(`(()=>{fetch('/T-h4',{method:'POST',body:'x=1',...${h}}).catch(()=>{});return 1})()`); let p = await s.next('h'); if (!p.cardNumber) { await s.say(p, true); p = await s.next('h'); } expect(p).toMatchObject({ method: 'POST', cardNumber: true }); await s.say(p, false); await nap(500); expect(arrived.slice(m)).toEqual([]);
    await run(`fetch('http://localhost:${site.address().port}/p%61yment?token=x',{mode:'no-cors'}).then(()=>1,()=>0)`); expect(await s.pending('h')).toEqual([]); expect(arrived.slice(n)).toHaveLength(1);
    expect((await s.call('GET', '/egress-gate/audit')).data.entries[0]).toMatchObject({ decision: 'refused', reason: 'your-rule-never-pay-here' });
  }, 60000);

  test('asking for the PDF of a page that put a card in its own address goes through the gate', async () => {
    const s = await server('pdf', {}); const { data } = await s.open('p', `${root}/page`); await s.call('POST', `/tabs/${data.tabId}/evaluate`, { userId: 'p', expression: "history.replaceState(0,'','/moved?x=4242424242424242')" }); const n = arrived.length;
    const going = s.call('POST', `/tabs/${data.tabId}/fetch-current-resource`, { userId: 'p' }); await s.say(await s.next('p'), false); expect((await going).status).toBeGreaterThanOrEqual(400); expect(arrived.slice(n)).toEqual([]);
  }, 60000);

  test('the file can not be read back through the server', async () => {
    const f = mine(); const s = await server('peek', { detailsFile: f }); const { data } = await s.open('a', `${root}/page`); expect(data.tabId).toBeTruthy();
    for (const r of [await s.open('a', `file://${f}`), await s.call('POST', `/tabs/${data.tabId}/navigate`, { userId: 'a', url: `file://${f}` }), await s.call('POST', `/tabs/${data.tabId}/upload`, { userId: 'a', selector: 'input', path: f }), await s.call('POST', `/tabs/${data.tabId}/evaluate`, { userId: 'a', expression: `fetch('file://${f}').then(r=>r.text()).catch(e=>'no')` })]) expect(r.text).not.toMatch(SECRET);
  }, 60000);

  test('new sites are asked about once, their pictures and frames are not, and never-pay refuses without asking', async () => {
    const s = await server('rules', { rules: { askNewSites: true, neverPay: ['127.0.0.1'] } });
    let going = s.open('n', `${root}/mixed`); let q = await s.next('n'); expect(q).toMatchObject({ newSite: '127.0.0.1', heldBecause: 'new-site' }); await s.say(q, true, 'session'); const { data } = await going; expect(data.tabId).toBeTruthy();
    await nap(1500); expect(await s.pending('n')).toEqual([]); for (const f of ['/a.png', '/b.js', '/page']) expect(arrived.some((a) => a.url === f)).toBe(true);
    const nav = (url) => s.call('POST', `/tabs/${data.tabId}/navigate`, { userId: 'n', url }); expect((await nav(`${root}/page`)).status).toBe(200);
    going = nav(`${root}/away`); q = await s.next('n'); expect(q.newSite).toBe('localhost'); const n = arrived.length; await s.say(q, false); await going; expect(arrived.slice(n)).toEqual([]);
    await nav(`${root}/page?again`); await s.call('POST', `/tabs/${data.tabId}/evaluate`, { userId: 'n', expression: "fetch('/T',{method:'POST',body:JSON.stringify({cardNumber:'4242424242424242'})}).catch(()=>1)" });
    expect(await s.pending('n')).toEqual([]); expect((await s.call('GET', '/egress-gate/audit')).data.entries[0]).toMatchObject({ decision: 'refused', reason: 'your-rule-never-pay-here' }); expect(arrived.some((a) => a.method === 'POST')).toBe(false);
  }, 90000);

  test('broken rules, or a broken settings file: no browser session at all, and it says why', async () => {
    const [a, b] = await Promise.all([server('typo', { rules: { neverpay: ['shop.test'] } }), server('broken', '{"plugins": {"egress-gate": {"approvals": "mac",}}}')]); const n = arrived.length;
    for (const [s, says] of [[a, /neverpay/], [b, /settings file/]]) { const r = await s.open('x', `${root}/page`); expect(r.status).toBeGreaterThanOrEqual(400); expect(r.text).toMatch(says); expect((await s.call('GET', '/egress-gate/armed')).status).toBe(503); }
    expect(arrived.length).toBe(n);
  }, 90000);
}
