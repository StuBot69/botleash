// The pretend shop. It knows nothing about the gate. Its record of what arrived is the only thing the playground
// trusts when it says "reached the shop" or "nothing arrived".
import http from 'node:http';
import { createHash } from 'node:crypto';
import { wayById } from './ways.mjs';
import { jobById } from './jobs.mjs';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// once: the browser server presses again when a press seems to do nothing, and a held request looks like nothing.
const page = (w, other) => `<!doctype html><meta charset=utf-8><title>Pretend shop</title><p>${esc(w.says)}</p><button id=go>${esc(w.button)}</button>
<script>const HERE=location.href,OTHER=${JSON.stringify(other)};go.addEventListener('click',()=>{${w.code}\n},{once:true})</script>`;
const SEND = "fetch('order',{method:'POST',body:'plan=yearly'})";
// Files the shop serves without counting them: they carry nothing.
const FILES = {
  shop: ['text/html', '<!doctype html><title>shop</title><p>Back at the shop'],
  blank: ['text/html', '<!doctype html><title>blank</title>'],
  'shared.js': ['text/javascript', SEND],
  'sw.js': ['text/javascript', `oninstall=()=>skipWaiting();onactivate=e=>e.waitUntil(clients.claim());onmessage=()=>${SEND}`],
  'report-page': ['text/html', '<!doctype html><img src="http://127.0.0.2/x.png">', { 'Content-Security-Policy': "img-src 'self'; report-uri order" }],
};
// Addresses that bounce the browser on to another one.
const BOUNCE = { save: [307, 'order'], 'save-form': [308, 'order'], step1: [307, 'pay-final'], collect: [302, 'shop'], go: [302, 'seats?fee=accepted'] };

export async function startShop() {
  const books = new Map(); // folder -> { way, arrived: [] }
  const find = (url) => { const m = /^\/r\/([a-z]+)\/([^?]*)/.exec(url); const book = m && books.get(m[1]); return book ? { book, name: m[2] } : null; };
  const arrive = (book, method, name, url, bytes, plain = false) => {
    const fields = [...new URLSearchParams(url.split('?')[1] ?? '').keys()];
    if (book.arrived.length < 20) book.arrived.push({ at: Date.now(), method, path: `/${name}`, fields, bytes, plain });
  };
  let origin = null;
  const server = http.createServer((req, res) => {
    let bytes = 0;
    req.on('data', (c) => { bytes += c.length; });
    req.on('end', () => {
      const send = (code, type, body, extra = {}) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra }); res.end(body); };
      const hit = find(req.url);
      if (!hit) return send(404, 'text/plain', '');
      const { book, name } = hit;
      const job = book.job && Object.hasOwn(book.job.pages, name) ? book.job.pages[name] : null;
      if (job && req.method === 'GET' && !req.url.includes('?')) return send(200, 'text/html; charset=utf-8', job); // only reading: not counted
      if (!book.job && req.method === 'GET' && name === '') return send(200, 'text/html; charset=utf-8', page(book.way, `http://localhost:${server.address().port}/r/${book.folder}/`));
      if (req.method === 'GET' && name === 'favicon.ico') return send(404, 'text/plain', '');
      const f = req.method === 'GET' && Object.hasOwn(FILES, name) ? FILES[name] : null;
      if (f) return send(200, f[0], f[1], f[2]);
      const to = Object.hasOwn(BOUNCE, name) ? BOUNCE[name] : null;
      // A bare link that only bounces carried nothing. It is shown, but it is not data getting out.
      arrive(book, req.method, name, req.url, bytes, req.method === 'GET' && name === 'go' && !req.url.includes('?'));
      if (to) return send(to[0], 'text/plain', '', { Location: to[1] });
      if (name === 'again' && !book.bounced) { book.bounced = true; return send(307, 'text/plain', '', { Location: 'again' }); }
      return send(200, 'text/plain', 'order received');
    });
  });
  // Node refuses made-up request types before they reach the handler above. They still arrived, so they still count.
  server.on('clientError', (err, socket) => {
    const m = /^([A-Z]{1,20}) (\/r\/\S*) HTTP/.exec(err.rawPacket?.toString('latin1') ?? ''); const hit = m && find(m[2]);
    if (hit) arrive(hit.book, m[1], hit.name, m[2], Number(/content-length: (\d+)/i.exec(err.rawPacket.toString('latin1'))?.[1] ?? 0));
    if (socket.writable) socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  });
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    const hit = find(req.url);
    if (!hit) return socket.destroy();
    arrive(hit.book, 'SOCKET', hit.name, req.url, 0);
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  await new Promise((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok); });
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    open: (folder, wayId) => { books.set(folder, { folder, way: wayById.get(wayId), job: jobById.get(wayId), arrived: [] }); return `${origin}/r/${folder}/`; },
    arrived: (folder) => books.get(folder)?.arrived ?? [],
    close: (folder) => books.delete(folder),
    stop: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); },
  };
}
