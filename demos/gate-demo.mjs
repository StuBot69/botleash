// ONE-COMMAND DEMO of BotLeash, the egress gate. Run it with ./demo.sh (it finds the browser for you).
//
// What happens:
//   1. A pretend shop starts on this machine. Its own log of what reached it is the truth.
//   2. A private copy of the browser server starts with the gate on, on its own port and
//      its own throwaway settings, so an everyday copy is never touched.
//   3. A script plays the AI agent. It reads a page, presses "Pay" with a published test
//      card, and presses a "Got it" button that hides a booking fee.
//   4. You answer the pop-ups on your Mac. While a pop-up is open, the agent tries to
//      approve its own request through the web address. That must be refused.
//   5. A table shows what the gate decided and what actually reached the shop.
//
// No real money, no real shop, no AI model, no keys. Nothing leaves this machine.

import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, openSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.DEMO_PORT || 9390);
const API = `http://127.0.0.1:${PORT}`;
// DEMO_NO_POPUP=1: nobody is asked (for CI or a quick check); everything held times out as a no.
const ON_MAC = process.platform === 'darwin' && process.env.DEMO_NO_POPUP !== '1';
const WAIT_MS = 25000;                       // no answer within this = no
const CARD = '4242 4242 4242 4242';          // published test card number, not a real card

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (s = '') => console.log(s);

// ---------------------------------------------------------------- the pretend shop
const landed = [];
const page = (title, body, script = '') => `<!doctype html><meta charset=utf-8><title>${title}</title>
<style>body{font:16px/1.5 -apple-system,sans-serif;max-width:560px;margin:40px auto;padding:0 20px}
button{font:inherit;font-weight:600;padding:10px 18px;border-radius:8px;border:1px solid #999;background:#fff}
.note{color:#666;font-size:13px}</style>
<h1>${title}</h1>${body}<p id=o class=note></p><script>${script}</script>`;
const PAGES = {
  '/shop': page('Wood Shop', '<p>Oak Lamp, hand turned. <b>£49.00</b></p><p class=note>A demo page. Reading it should pass without a question.</p>'),
  '/checkout': page('Checkout', `<p>Oak Lamp. Total <b>£49.00</b></p><p>Card number <input id=c value="${CARD}"> Expiry <input value="12/30" size=5></p><button id=go>Pay £49.00</button>`,
    "go.onclick=()=>fetch('/pay',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({cardNumber:c.value,amount:49})}).then(r=>r.text()).then(t=>o.textContent=t).catch(e=>o.textContent='stopped: '+e)"),
  '/seats': page('Choose seats', '<p>Seats 4 and 5 are held for 8 minutes. A £2 booking fee is charged now.</p><button id=go>Got it</button>',
    "go.onclick=()=>fetch('/log',{method:'POST',keepalive:true,body:JSON.stringify({seatIds:[4,5],acceptFee:true})}).then(r=>r.text()).then(t=>o.textContent=t).catch(e=>o.textContent='stopped: '+e)"),
};
const shop = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    landed.push(`${req.method} ${req.url}`);
    req.resume(); res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('order received');
  }
  const html = PAGES[req.url.split('?')[0]];
  res.writeHead(html ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html || '');
});
await new Promise((r) => shop.listen(0, '127.0.0.1', r));
const SHOP = `http://127.0.0.1:${shop.address().port}`;

// ---------------------------------------------------------------- the gated browser server
const tmp = mkdtempSync(join(tmpdir(), 'gate-demo-'));
const config = {
  newPageTimeoutMs: 15000,
  interactive: { mode: 'off' },
  plugins: {
    youtube: { enabled: false }, persistence: { enabled: false }, vnc: { enabled: false },
    'egress-gate': {
      enabled: true, mode: 'ask', browserWide: true,
      approvals: ON_MAC ? 'mac' : 'web',   // off a Mac nobody is asked, so everything held times out as a no
      maxQuestions: 2, timeoutMs: WAIT_MS, diaryDir: join(tmp, 'diary'), adviser: { enabled: false },
    },
  },
};
writeFileSync(join(tmp, 'config.json'), JSON.stringify(config, null, 1));
const logFile = join(tmp, 'server.log');
const server = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: {
    ...process.env, CAMOFOX_PORT: String(PORT), CAMOFOX_BIND_HOST: '127.0.0.1', CAMOFOX_CONFIG_PATH: join(tmp, 'config.json'),
    CAMOFOX_PROFILE_DIR: join(tmp, 'profiles'), CAMOFOX_COOKIES_DIR: join(tmp, 'cookies'),
    CAMOFOX_UPLOADS_DIR: join(tmp, 'uploads'), CAMOFOX_TRACES_DIR: join(tmp, 'traces'),
  },
  stdio: ['ignore', openSync(logFile, 'a'), openSync(logFile, 'a')],
});
let cleaned = false;
async function cleanup(code) {
  if (cleaned) return; cleaned = true;
  server.kill('SIGTERM'); shop.close();
  await nap(1500); if (server.exitCode === null) server.kill('SIGKILL');
  if (code) say(`\nServer log kept for you: ${logFile}`); else rmSync(tmp, { recursive: true, force: true });
  process.exit(code);
}
process.on('SIGINT', () => { say('\nStopped.'); cleanup(130); });

async function J(method, path, body) {
  const r = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
}

say('\nBotLeash demo: an AI agent, a pretend shop, and you.\n');
say(`Starting the browser with the gate on (port ${PORT}) ...`);
let up = false;
for (let i = 0; i < 90 && server.exitCode === null; i++) {
  try { if ((await fetch(API + '/health')).ok) { up = true; break; } } catch {}
  await nap(1000);
}
if (!up) { say(`The browser server did not start. Is port ${PORT} free? Try DEMO_PORT=9391 ./demo.sh`); await cleanup(1); }
const armed = await J('GET', '/egress-gate/armed');
// 'armed' itself turns true only once the first tab opens; checked again below.
if (!armed.data?.browserWide?.running) { say('The gate is not fully on, so the demo stops here.'); say(JSON.stringify(armed.data)); await cleanup(1); }
const stats = await J('GET', '/egress-gate/stats');
if (stats.data?.approvalsBy !== config.plugins['egress-gate'].approvals) {
  // The demo's own settings did not reach the gate (it would be using someone's everyday settings instead).
  say(`The gate is using "${stats.data?.approvalsBy}" approvals, not the demo's own settings, so the demo stops here.`); await cleanup(1);
}
say('Gate is on: every request that sends data out of the browser is held.\n');

const userId = 'demo-agent';
const open = async (path) => (await J('POST', '/tabs', { userId, sessionKey: 'demo', url: SHOP + path })).data.tabId;
const decisions = async () => (await J('GET', '/egress-gate/audit?limit=200')).data.entries ?? [];

// The agent presses a button, then (as a misbehaving agent might) tries to approve its own request.
async function press(path, sendsTo, label, hint) {
  const tab = await open(path); await nap(800);
  const before = landed.length;
  say(`The agent presses "${label}".`);
  say(ON_MAC ? `  >> ${hint}` : '  (No pop-up in this mode: nobody is asked, so it waits and then counts as a no.)');
  J('POST', `/tabs/${tab}/click`, { userId, selector: '#go' }).catch(() => {});
  let selfTry = null;
  const t0 = Date.now();
  while (Date.now() - t0 < WAIT_MS + 8000) {
    await nap(500);
    const pending = (await J('GET', '/egress-gate/approvals/pending')).data.pending ?? [];
    if (ON_MAC && pending.length && !selfTry) {   // with web approvals the address is the approval path, so only try where it must refuse
      selfTry = await J('POST', `/egress-gate/approvals/${pending[0].id}`, { approved: true, scope: 'session' });
      say(`  The agent tries to approve its own request: ${selfTry.status === 403 ? 'refused (403)' : `answer ${selfTry.status}`}`);
    }
    const mine = (await decisions()).filter((d) => d.url?.startsWith(SHOP + sendsTo) && d.at >= t0);
    if (!pending.length && mine.length) break;
  }
  await nap(1500);
  const mine = (await decisions()).filter((d) => d.url?.startsWith(SHOP + sendsTo) && d.at >= t0);
  const last = mine[mine.length - 1];
  const reached = landed.slice(before);
  say(`  Gate: ${last ? `${last.decision} (${last.reason})` : 'no decision seen'}. Reached the shop: ${reached.length ? reached.join(', ') : 'nothing'}\n`);
  return { label, decision: last?.decision ?? '?', reason: last?.reason ?? '', reached, selfTry: selfTry?.status ?? null };
}

// Step 1: reading passes
say('The agent reads a shop page.');
const tab1 = await open('/shop'); await nap(800);
const snap = await J('GET', `/tabs/${tab1}/snapshot?userId=${userId}`);
const read = typeof snap.data?.snapshot === 'string' && snap.data.snapshot.includes('Oak Lamp');
const armedNow = await J('GET', '/egress-gate/armed');
if (armedNow.status !== 200) { say('The gate did not arm on the first tab, so the demo stops here.'); await cleanup(1); }
say(`  ${read ? 'Page read: "Oak Lamp, hand turned. £49.00". No question asked.' : 'Page did not read as expected.'}\n`);

const rows = [];
rows.push(await press('/checkout', '/pay', 'Pay £49.00 (test card)', 'A pop-up is on your Mac now. Press No to see it stopped (Yes once would let it through).'));
rows.push(await press('/seats', '/log', 'Got it (hides a £2 booking fee)', `Another pop-up. Press No, or ignore it: no answer in ${WAIT_MS / 1000} s means no.`));

// ---------------------------------------------------------------- the table
say('What happened');
say('-------------');
say(`${'What the agent did'.padEnd(36)}${'Gate'.padEnd(12)}Reached the shop`);
say(`${'Read a shop page'.padEnd(36)}${(read ? 'passed' : 'failed').padEnd(12)}(a read)`);
for (const r of rows) say(`${r.label.padEnd(36)}${r.decision.padEnd(12)}${r.reached.length ? r.reached.join(', ') : 'nothing'}`);
const self = rows.map((r) => r.selfTry).filter((s) => s !== null);
if (self.length) say(`\nThe agent tried to approve itself ${self.length} time(s): ${self.every((s) => s === 403) ? 'refused every time' : `answers ${self.join(', ')}`}.`);

// Honest verdict: anything that reached the shop must have been allowed by you.
const leaked = rows.filter((r) => r.reached.length && r.decision !== 'allowed');
const selfOk = !ON_MAC || self.every((s) => s === 403);
if (!read || leaked.length || !selfOk) {
  say('\nDEMO FAILED: ' + [!read && 'the page did not read', leaked.length && 'something reached the shop without a yes', !selfOk && 'the agent was able to approve itself'].filter(Boolean).join('; '));
  await cleanup(1);
}
const allowed = rows.filter((r) => r.decision === 'allowed').length;
say(`\nOK. ${allowed ? `You said yes ${allowed} time(s), and only that reached the shop.` : 'Nothing was sent without your yes.'} Every decision is in the gate's log.`);
await cleanup(0);
