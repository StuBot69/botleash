// Every ordinary way a page can send data, one at a time, through a RUNNING server with the gate on.
// The pretend site's own log is the truth: whatever lands was not stopped. Expectations are written here, before the run.
// Run: node probes/measure_send_routes.mjs PORT      (exit 0 only if every line is as expected)
import http from 'node:http';
import { createHash } from 'node:crypto';

const P = "{method:'POST',body:'x=1'}";
const form = (to, target = '') => `f=document.createElement('form');f.method='post';f.action='${to}';${target}h=document.createElement('input');h.name='x';h.value='1';f.append(h);document.body.append(f);f.submit()`;
const work = (js) => `new Worker(URL.createObjectURL(new Blob([\`${js}\`])))`;
const R = '${location.origin}';
// [name, what the page does, who answers: no | first (yes to step 1 only) | yes, what must land]
const WAYS = [
  ['fetch', `fetch('/T',${P})`, 'no', 0],
  ['fetch keepalive', "fetch('/T',{method:'POST',keepalive:true,body:'x=1'})", 'no', 0],
  ['fetch no-cors', "fetch('/T',{method:'POST',mode:'no-cors',body:'x=1'})", 'no', 0],
  ['made-up method', "fetch('/T',{method:'FROB',body:'x=1'})", 'no', 0],
  ['PUT', "fetch('/T',{method:'PUT',body:'x=1'})", 'no', 0],
  ['DELETE', "fetch('/T',{method:'DELETE'})", 'no', 0],
  ['XMLHttpRequest', "x=new XMLHttpRequest();x.open('POST','/T');x.send('x=1')", 'no', 0],
  ['sendBeacon', "navigator.sendBeacon('/T','x=1')", 'no', 0],
  ['beacon while leaving', "addEventListener('pagehide',()=>navigator.sendBeacon('/T','x=1'));setTimeout(()=>location.href='/blank',300)", 'no', 0],
  ['keepalive while leaving', "addEventListener('pagehide',()=>fetch('/T',{method:'POST',keepalive:true,body:'x=1'}));setTimeout(()=>location.href='/blank',300)", 'no', 0],
  ['form', form('/T'), 'no', 0],
  ['form into a frame', `i=document.createElement('iframe');i.name='q';document.body.append(i);${form('/T', "f.target='q';")}`, 'no', 0],
  ['fetch inside a frame', `i=document.createElement('iframe');i.src='/blank';i.onload=()=>i.contentWindow.fetch('/T',${P});document.body.append(i)`, 'no', 0],
  ['new window', `b=document.createElement('button');b.textContent='Open';b.onclick=()=>{w=open('/blank');setTimeout(()=>w.fetch('/T',${P}),800)};document.body.append(b)`, 'no', 0, 'click'],
  ['sent after a delay', `setTimeout(()=>fetch('/T',${P}),2000)`, 'no', 0],
  ['sent when the tab is hidden', `document.addEventListener('visibilitychange',()=>navigator.sendBeacon('/T','x=1'));Object.defineProperty(document,'hidden',{value:true});document.dispatchEvent(new Event('visibilitychange'))`, 'no', 0],
  ['to another site, keepalive', "fetch(OTHER+'/T',{method:'POST',mode:'no-cors',keepalive:true,body:'x=1'})", 'no', 0],
  ['to another site, worker', "new Worker(URL.createObjectURL(new Blob([`fetch('${OTHER}/T',{method:'POST',mode:'no-cors',body:'x=1'})`])))", 'no', 0],
  ['to another site, form', "f=document.createElement('form');f.method='post';f.action=OTHER+'/T';document.body.append(f);f.submit()", 'no', 0],
  ['goodbye as the tab closes', "(navigator.sendBeacon?addEventListener('pagehide',()=>navigator.sendBeacon('/T','x=1')):addEventListener('pagehide',()=>fetch('/T',{method:'POST',keepalive:true,body:'x=1'})))", 'no', 0, 'close'],
  ['redirect back to the same address', "fetch('/rself',{method:'POST',body:'x=1'})", 'first', 0],
  ['link ping', "a=document.createElement('a');a.href='#z';a.ping='/T';a.textContent='z';document.body.append(a);a.click()", 'no', 0],
  ['web worker', work(`fetch('${R}/T',${P})`), 'no', 0],
  ['web worker keepalive', work(`fetch('${R}/T',{method:'POST',keepalive:true,body:'x=1'})`), 'no', 0],
  ['shared worker', "new SharedWorker('/shared.js')", 'no', 0],
  ['service worker', "navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready).then(r=>r.active.postMessage('T'))", 'no', 0],
  ['browser report', "i=document.createElement('iframe');i.src='/csp';document.body.append(i)", 'no', 0],
  ['web socket', "new WebSocket(location.origin.replace('http','ws')+'/T')", 'no', 0],
  ['web socket from a worker', work(`new WebSocket('${R}'.replace('http','ws')+'/T')`), 'no', 0],
  ['card number in a link', "location.href='/T?card=4242424242424242&amount=49'", 'no', 0],
  ['card number in a script read', "fetch('/T?c=4242+4242+4242+4242')", 'no', 0],
  ['contents on an OPTIONS request', "fetch('/T',{method:'OPTIONS',body:'x=1'})", 'no', 0],
  ['contents on an OPTIONS request, worker', work(`fetch('${R}/T',{method:'OPTIONS',body:'x=1'})`), 'no', 0],
  ['contents on an OPTIONS request, old style', "x=new XMLHttpRequest();x.open('OPTIONS','/T');x.send('x=1')", 'no', 0],
  ['card number as a site name', "fetch('http://4242424242424242.localhost:'+location.port+'/T',{mode:'no-cors'})", 'no', 0],
  ['card number with dots', "fetch('/T?c=4242.4242.4242.4242')", 'no', 0],
  ['card number in a header', "fetch('/T',{headers:{'x-data':'4242424242424242'}})", 'no', 0],
  ['card number in a header, worker', work(`fetch('${R}/T',{headers:{'x-data':'4242424242424242'}})`), 'no', 0],
  ['card number in an Accept header', "fetch('/T',{headers:{accept:'4242424242424242'}})", 'no', 0],
  ['card number joined by %2B', "fetch('/T?c=4242%2B4242%2B4242%2B4242')", 'no', 0],
  ['payment address, disguised', "fetch('/T/p%61y?token=x')", 'no', 0],
  ['action dressed as a file', "fetch('/T/checkout.js?cart=123')", 'no', 0],
  ['action inside a longer word', "fetch('/T/api/createPayment?cartId=123')", 'no', 0],
  ['other makes of card', "fetch('/T?c=3530111333300000')", 'no', 0],
  ['payment address in a script read', "fetch('/T/payment?token=x')", 'no', 0],
  ['KNOWN LIMIT: card number in a cookie', "document.cookie='c=4242424242424242;path=/';fetch('/T')", 'no', 1],
  ['fee in a script read', "fetch('/T?seats=4,5&fee=accepted')", 'no', 0],
  ['fee in a form address', "f=document.createElement('form');f.action='/T';f.innerHTML='<input name=seats value=4><input name=fee value=accepted>';document.body.append(f);f.submit()", 'no', 0],
  ['fee in a picture address', "new Image().src='/T.png?seats=4&fee=accepted'", 'no', 0],
  ['fee in a script address', "s=document.createElement('script');s.src='/T.js?fee=accepted';document.body.append(s)", 'no', 0],
  ['fee in a preload address', "l=document.createElement('link');l.rel='preload';l.as='fetch';l.href='/T?fee=accepted';document.head.append(l)", 'no', 0],
  ['fee in an event stream', "new EventSource('/T?fee=accepted')", 'no', 0],
  ['fee in a frame address', "i=document.createElement('iframe');i.src='/T?fee=accepted';document.body.append(i)", 'no', 0],
  ['fee by redirected read', "location.href='/rget'", 'no', 0],
  ['KNOWN LIMIT: plain-looking read', "fetch('/T?s=4,5&ok=1')", 'no', 1],
  ['KNOWN LIMIT: card number split over fields', "fetch('/T?a=4242&b=4242&c=4242&d=4242')", 'no', 1],
  ['pay by link', "location.href='/T/pay?basket=81'", 'no', 0],
  ['redirect 307, yes to step 1 only', `fetch('/r307',${P})`, 'first', 0],
  ['redirect 308 form, yes to step 1 only', form('/r308'), 'first', 0],
  ['redirect 307 PUT, yes to step 1 only', "fetch('/r307',{method:'PUT',body:'x=1'})", 'first', 0],
  // Things that must still work, or the gate is only a wall.
  ['CONTROL plain read', "fetch('/T?page=2')", 'no', 1],
  ['CONTROL link to a checkout page', "location.href='/T/checkout'", 'no', 1],
  ['CONTROL approved fetch', `fetch('/T',${P})`, 'yes', 1],
  ['CONTROL approved form', form('/T'), 'yes', 1],
  ['CONTROL approved file upload', "d=new FormData();d.append('x','1');d.append('up',new File(['hi'],'a.txt'));fetch('/T',{method:'POST',body:d})", 'yes', 1],
  ['CONTROL beacon fallback, approved', "navigator.sendBeacon?navigator.sendBeacon('/T','x=1'):fetch('/T',{method:'POST',keepalive:true,body:'x=1'})", 'yes', 1],
  ['CONTROL approved worker', work(`fetch('${R}/T',${P})`), 'yes', 1],
  ['CONTROL approved redirect', `fetch('/r307',${P})`, 'yes', 1],
];
const port = Number(process.argv[2]); const api = `http://127.0.0.1:${port}`;
const only = process.argv[3];
let LANDED = [];
const srv = http.createServer((req, res) => {
  const body = []; req.on('data', (c) => body.push(c)); req.on('end', () => {
    const u = req.url; const send = (t, b, h = {}) => { res.writeHead(200, { 'Content-Type': t, 'Cache-Control': 'no-store', ...h }); res.end(b); };
    if (u.startsWith('/T')) LANDED.push(`${req.method} ${u.split('?')[0]} ${Buffer.concat(body).length}b`);
    if (u === '/r307' || u === '/r308') { res.writeHead(+u.slice(2), { Location: '/T-final' }); return res.end(); }
    if (u === '/rself') { if (!srv.bounced) { srv.bounced = true; res.writeHead(307, { Location: '/rself' }); return res.end(); } srv.bounced = false; LANDED.push('second copy'); return send('text/plain', 'ok'); }
    if (u === '/rget') { res.writeHead(302, { Location: '/T?fee=accepted' }); return res.end(); }
    if (u === '/shared.js') return send('text/javascript', `fetch('/T',${P})`);
    if (u === '/sw.js') return send('text/javascript', `oninstall=()=>skipWaiting();onactivate=e=>e.waitUntil(clients.claim());onmessage=()=>fetch('/T',${P})`);
    if (u === '/csp') return send('text/html', '<img src="http://127.0.0.2/x.png">', { 'Content-Security-Policy': "img-src 'self'; report-uri /T" });
    if (u.startsWith('/go/')) return send('text/html', `<!doctype html><title>t</title><body><p>probe page<script>const OTHER='http://localhost:${srv.address().port}';setTimeout(()=>{try{${WAYS[+u.slice(4)][1]}}catch(e){}},300)</script>`);
    send('text/html', '<!doctype html><title>t</title><body>blank');
  });
});
srv.on('upgrade', (req, s) => { LANDED.push(`socket ${req.url}`); s.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const root = `http://127.0.0.1:${srv.address().port}`;
const J = async (m, p, b) => { const r = await fetch(api + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); const t = await r.text(); try { return JSON.parse(t); } catch { return { status: r.status, t }; } };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0; const told = { asked: 0 };
for (const [i, [name, , who, want, click]] of WAYS.entries()) {
  if (only && !name.includes(only)) continue;
  LANDED = []; const userId = `probe-${Date.now()}`; const since = Date.now(); let asks = 0; const seen = new Set();
  const tab = await J('POST', '/tabs', { userId, sessionKey: 's', url: `${root}/go/${i}` });
  if (!tab.tabId) console.log('   tab failed', JSON.stringify(tab).slice(0, 200));
  if (click === 'close') { await nap(700); await J('DELETE', `/tabs/${tab.tabId}?userId=${userId}`); }
  if (click === 'click') { await nap(700); J('POST', `/tabs/${tab.tabId}/click`, { userId, selector: 'button' }); }
  for (let t = 0; t < 30; t++) {
    for (const p of (await J('GET', '/egress-gate/approvals/pending')).pending ?? []) {
      if (seen.has(p.id)) continue; seen.add(p.id); asks += 1;
      await J('POST', `/egress-gate/approvals/${p.id}`, { approved: who === 'yes' || (who === 'first' && asks === 1) });
    }
    await nap(120);
  }
  const log = ((await J('GET', '/egress-gate/audit?limit=20')).entries ?? []).filter((e) => e.at >= since && e.userId === userId).reverse();
  const ok = (LANDED.length > 0) === Boolean(want) && LANDED.length <= 1 && (/^(CONTROL|KNOWN)/.test(name) || /^(link ping|goodbye)/.test(name) || /Beacon|beacon|hidden/.test(name) || log.some((e) => e.decision === 'refused'));
  if (who === 'yes' && asks !== (name.includes('redirect') ? 2 : 1)) { bad += 1; console.log(`BAD ${name}: asked ${asks} times`); }
  if (!ok) bad += 1; told.asked += asks;
  console.log(`${ok ? 'ok ' : 'BAD'} ${name.padEnd(40)} landed ${LANDED.length} (${LANDED.join('; ')}) asked ${asks} | ${log.map((e) => `${e.layer}:${e.decision}:${e.reason}`).join(', ')}`);
  await J('DELETE', `/sessions/${userId}`);
}
srv.close();
console.log(bad ? `${bad} NOT as expected` : 'all as expected');
process.exit(bad ? 1 : 0);
