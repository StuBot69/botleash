/** Attempts to get out of a real Chrome without being asked about. The pretend site's own log decides. */
import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { execFileSync, spawn } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { chromeLaunchOptions } from '../../lib/chrome.js';
import { createHoldingProxy } from './lib/proxy.js';
import { makeProxyKey } from './lib/proxykey.js';
import { describeChrome } from './test-helpers.js';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (s) => new Promise((r) => { s.listen(0, '127.0.0.1', () => r(s.address().port)); });

describeChrome('Chrome cannot get out any other way', (bin) => {
  const arrived = []; let site; let root; let secure; let udp; const packets = []; const stops = []; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-chrome-'));
  beforeAll(async () => {
    const page = (q, r) => { if (q.url === '/favicon.ico') { r.writeHead(404); return r.end(); } const b = []; q.on('data', (c) => b.push(c)); q.on('end', () => {
      arrived.push({ method: q.method, url: q.url, bytes: Buffer.concat(b) });
      if (q.url === '/sw.js') { r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end("onmessage=()=>fetch('/T-sw',{method:'POST',body:'x'})"); }
      if (q.url === '/drip') { r.writeHead(200, { 'content-type': 'text/event-stream' }); r.write('data: one\n\n'); return undefined; }
      if (q.url === '/doc.pdf') { r.writeHead(200, { 'content-type': 'application/pdf' }); return r.end('%PDF-1.4\n%%EOF\n'); }
      if (q.url === '/file') { r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="a.bin"' }); return r.end(Buffer.alloc(300000, 7)); }
      r.writeHead(200, { 'content-type': 'text/html', 'set-cookie': ['a=1', 'b=2'] }); return r.end('<!doctype html><title>t</title><p>page'); }); };
    site = http.createServer(page); root = `http://127.0.0.1:${await listen(site)}`;
    const k = makeProxyKey({ host: 'localhost' }); secure = https.createServer({ key: k.key, cert: k.cert }, page); await listen(secure);
    udp = dgram.createSocket('udp4'); udp.on('message', (m) => packets.push(m)); await new Promise((r) => udp.bind(0, '127.0.0.1', r));
  });
  afterAll(async () => { for (const s of stops) await s(); for (const s of [site, secure]) { s.closeAllConnections(); s.close(); } udp.close(); fs.rmSync(dir, { recursive: true, force: true }); }, 30000);

  async function server(name, more = {}) {
    const probe = net.createServer(); const port = await listen(probe); probe.close(); const home = path.join(dir, name); fs.mkdirSync(home); const file = (f) => path.join(home, f);
    fs.writeFileSync(file('config.json'), JSON.stringify({ browser: { engine: 'chrome', executablePath: bin }, plugins: { youtube: false, persistence: false, vnc: false, 'egress-gate': { enabled: true, approvals: 'web', timeoutMs: 8000, diaryDir: file('diary'), ...more } } }));
    const out = fs.openSync(file('log'), 'w');
    const child = spawn(process.execPath, ['server.js'], { cwd: new URL('../..', import.meta.url).pathname, stdio: ['ignore', out, out], env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, CAMOFOX_PORT: String(port), CAMOFOX_BIND_HOST: '127.0.0.1', CAMOFOX_CONFIG_PATH: file('config.json'), CAMOFOX_PROFILE_DIR: file('p'), CAMOFOX_COOKIES_DIR: file('c'), CAMOFOX_UPLOADS_DIR: file('u'), CAMOFOX_TRACES_DIR: file('t') } });
    const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: r.status, data, text }; };
    for (let i = 0; i < 120; i++) { try { if ((await call('GET', '/health')).data.browserConnected) break; } catch { /* not up yet */ } await nap(150); }
    stops.push(async () => { if (child.exitCode !== null || child.signalCode) return; const gone = new Promise((r) => { child.once('exit', r); }); child.kill('SIGTERM'); await Promise.race([gone, nap(8000)]); if (child.exitCode === null) child.kill('SIGKILL'); });
    const pending = async () => (await call('GET', '/egress-gate/approvals/pending')).data.pending;
    return { child, call, file, pending, tab: async (user, url = `${root}/page`) => (await call('POST', '/tabs', { userId: user, sessionKey: 'k', url })).data.tabId, run: (user, tab, expression) => call('POST', `/tabs/${tab}/evaluate`, { userId: user, expression }), until: async (n) => { let q = []; for (let i = 0; i < 80 && q.length < n; i++) { q = await pending(); if (q.length < n) await nap(100); } return q; } };
  }

  test('the second lock: with the proxy taken away, Chrome can reach nothing, not even this machine by number', async () => {
    const p = createHoldingProxy({ ask: async () => true }); const { args } = await p.launchOptions(); const before = arrived.length;
    const loose = await chromium.launch(chromeLaunchOptions({ executablePath: bin, extra: { args } })); const free = await chromium.launch(chromeLaunchOptions({ executablePath: bin }));
    try {
      const { port } = site.address(); const page = await loose.newPage(); for (const u of [`${root}/x`, `http://localhost:${port}/x`]) await expect(page.goto(u, { timeout: 5000 })).rejects.toThrow(/ERR_NAME_NOT_RESOLVED|ERR_/);
      expect(arrived.length).toBe(before); expect((await (await free.newPage()).goto(`${root}/x`)).status()).toBe(200); // the same address works without the lock, so it was the lock
    } finally { await loose.close(); await free.close(); p.stop(); }
  }, 60000);

  test('video-call packets, web transport, sockets, background sync workers and a bad certificate: nothing leaves', async () => {
    const s = await server('routes'); const tab = await s.tab('a'); const before = arrived.length; const to = udp.address().port;
    await s.run('a', tab, `(async()=>{const c=new RTCPeerConnection({iceServers:[{urls:['stun:127.0.0.1:${to}','turn:127.0.0.1:${to}?transport=udp'],username:'u',credential:'c'}]});c.createDataChannel('x');await c.setLocalDescription(await c.createOffer());try{const t=new WebTransport('https://127.0.0.1:${to}/x');t.ready.catch(()=>{});t.closed.catch(()=>{})}catch{};try{new WebSocket('ws://127.0.0.1:${site.address().port}/T-ws')}catch{};await new Promise(r=>setTimeout(r,4000));return 1})()`);
    expect(packets).toHaveLength(0); // and the same call does send packets from an ordinary Chrome, so the listener works:
    const free = await chromium.launch(chromeLaunchOptions({ executablePath: bin })); try { const p = await free.newPage(); await p.goto(`${root}/page`); await p.evaluate(async (port) => { const c = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] }); c.createDataChannel('x'); await c.setLocalDescription(await c.createOffer()); await new Promise((r) => { setTimeout(r, 1500); }); }, to); } finally { await free.close(); } expect(packets.length).toBeGreaterThan(0);
    expect(arrived.slice(before).filter((a) => a.url.startsWith('/T'))).toEqual([]);
    const bad = await s.call('POST', `/tabs/${tab}/navigate`, { userId: 'a', url: `https://localhost:${secure.address().port}/secret` }); expect(bad.data.httpStatus ?? 502).toBe(502); expect(arrived.some((a) => a.url === '/secret')).toBe(false);
    const said = await s.run('a', tab, 'document.body.innerText'); expect(said.text).toMatch(/certificate for localhost is not valid/);
  }, 60000);

  test('video-call connections over TCP, plain and encrypted: ordinary Chrome connects, gated Chrome does not', async () => {
    let calls = 0; const relay = net.createServer((c) => { calls += 1; c.on('error', () => {}); c.on('data', () => {}); }); const to = await listen(relay); const s = await server('tcp'); const tab = await s.tab('a');
    const js = `(async()=>{for(const u of ['turn:127.0.0.1:${to}?transport=tcp','turns:127.0.0.1:${to}?transport=tcp','turn:localhost:${to}?transport=tcp']){const c=new RTCPeerConnection({iceServers:[{urls:u,username:'secret',credential:'c'}]});c.createDataChannel('x');await c.setLocalDescription(await c.createOffer())}await new Promise(r=>setTimeout(r,3000));return 1})()`;
    const free = await chromium.launch(chromeLaunchOptions({ executablePath: bin }));
    try { expect((await s.run('a', tab, js)).data.result).toBe(1); expect(calls).toBe(0); const p = await free.newPage(); await p.goto(`${root}/page`); await p.evaluate(js); expect(calls).toBeGreaterThan(0); } finally { await free.close(); relay.close(); }
  }, 60000);

  test('the gate is killed while holding: nothing gets out, and Chrome does not outlive it', async () => {
    const s = await server('killed'); const tab = await s.tab('a'); await s.call('POST', `/tabs/${tab}/evaluate`, { userId: 'a', expression: "navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready).then(()=>1)" });
    const before = arrived.length;
    await s.run('a', tab, "(()=>{fetch('/T-fetch',{method:'POST',body:'x'}).catch(()=>{});fetch('/T-keep',{method:'POST',keepalive:true,body:'x'}).catch(()=>{});new Worker(URL.createObjectURL(new Blob([`fetch('${location.origin}/T-worker',{method:'POST',body:'x'})`])));navigator.serviceWorker.ready.then(r=>r.active.postMessage(1));return 1})()");
    expect((await s.until(4)).map((q) => new URL(q.url).pathname).sort()).toEqual(['/T-fetch', '/T-keep', '/T-sw', '/T-worker']);
    const ours = () => execFileSync('ps', ['-axo', 'pid,ppid,command']).toString().split('\n').map((l) => l.trim().split(/\s+/)).filter((l) => l[1] === String(s.child.pid)).map((l) => Number(l[0])); const kids = ours(); expect(kids.length).toBeGreaterThan(1); const profile = /--user-data-dir=(\S+)/.exec(execFileSync('ps', ['-axww', '-o', 'pid=,command=']).toString().split('\n').find((l) => kids.includes(parseInt(l, 10)) && l.includes('--user-data-dir')))[1]; expect(fs.existsSync(profile)).toBe(true);
    s.child.kill('SIGKILL'); await nap(4000); expect(arrived.slice(before)).toEqual([]);
    for (const pid of kids) expect(() => process.kill(pid, 0)).toThrow('ESRCH'); expect(fs.existsSync(profile)).toBe(false);
  }, 60000);

  test('everyday things still work: one question per send, an approved upload byte for byte, cookies, live streams, downloads', async () => {
    const s = await server('works'); const tab = await s.tab('a'); let before = arrived.length;
    await s.run('a', tab, "(()=>{const f=new FormData();f.append('note','hi');f.append('doc',new Blob([new Uint8Array(500000).fill(9)]),'d.bin');window.r=fetch('/T-up',{method:'POST',body:f}).then(r=>r.status);return 1})()");
    const [q] = await s.until(1); expect(q.fields ?? []).toEqual(expect.arrayContaining(['note', 'doc'])); await s.call('POST', `/egress-gate/approvals/${q.id}`, { approved: true }); expect((await s.run('a', tab, 'window.r')).data.result).toBe(200);
    expect(arrived.slice(before)).toHaveLength(1); expect(arrived.at(-1).bytes.length).toBeGreaterThan(500000); expect(arrived.at(-1).bytes.filter((b) => b === 9).length).toBe(500000);
    // Said no once: the page hears no, and Chrome does not try again behind its back.
    before = arrived.length; await s.run('a', tab, "(()=>{window.n=fetch('/T-no',{method:'POST',body:'x'}).then(r=>r.status);return 1})()"); const [no] = await s.until(1); await s.call('POST', `/egress-gate/approvals/${no.id}`, { approved: false }); expect((await s.run('a', tab, 'window.n')).data.result).toBe(403); await nap(1000); expect(await s.pending()).toEqual([]); expect(arrived.length).toBe(before);
    expect((await s.run('a', tab, 'document.cookie')).data.result).toBe('a=1; b=2');
    expect((await s.run('a', tab, "new Promise(r=>{const e=new EventSource('/drip');e.onmessage=m=>{e.close();r(m.data)}})")).data.result).toBe('one');
    expect((await s.run('a', tab, "fetch('/file').then(r=>r.arrayBuffer()).then(b=>b.byteLength)")).data.result).toBe(300000);
    const doc = await s.tab('a', `${root}/doc.pdf`); expect((await s.call('POST', `/tabs/${doc}/fetch-current-resource`, { userId: 'a' })).data.download).toMatchObject({ mimeType: 'application/pdf', bytes: 15 });
    expect((await s.call('GET', '/egress-gate/armed')).data).toMatchObject({ armed: true });
  }, 60000);
});
