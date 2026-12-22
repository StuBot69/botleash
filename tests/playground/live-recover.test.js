// The add-on's process is killed on purpose. The gate must refuse everything, and the demo must come back by itself.
import { test, expect, afterAll } from '@jest/globals';
import { execSync } from 'node:child_process';
import { createBrowser } from '../../playground/browser.mjs';
import { startShop } from '../../playground/shop.mjs';
import { settings } from '../../playground/settings.mjs';
const nap = (ms) => new Promise((r) => setTimeout(r, ms)); let b; let shop; afterAll(async () => { await b?.stop(); await shop?.stop(); }, 30000);
function pages(root) { const rows = execSync('ps -Ao pid,ppid,args').toString().split('\n').slice(1).map((l) => { const p = l.trim().split(/\s+/); return { pid: +p[0], up: +p[1], tab: p.at(-1) === 'tab' }; }); const out = []; const walk = (id) => { for (const r of rows) if (r.up === id) { if (r.tab) out.push(r.pid); walk(r.pid); } }; walk(root); return out; }
test('after the add-on dies: nothing arrives, then a new browser holds as before', async () => {
  shop = await startShop(); b = createBrowser({ gate: true, port: 9481, env: settings.env, answerMs: 15000 }); await b.start(); const first = b.pid();
  const hold = async (f) => { const userId = `visitor-${f}`; const r = await b.call('POST', '/tabs', { userId, sessionKey: 'k', url: shop.open(f, 'got-it') }); if (r.status !== 200) return false; b.call('POST', `/tabs/${r.data.tabId}/click`, { userId, selector: '#go' }).catch(() => {}); for (let i = 0; i < 60; i++) { if ((await b.call('GET', '/egress-gate/approvals/pending')).data.pending.length) return true; await nap(100); } return false; };
  expect(await hold('aaaa')).toBe(true); const all = pages(b.pid()); expect(all.length).toBeGreaterThan(0); for (const pid of all) { try { process.kill(pid, 'SIGKILL'); } catch { /* went with another */ } }
  for (let i = 0; i < 200 && b.pid() === first; i++) await nap(100); expect(b.pid()).not.toBe(first); for (let i = 0; i < 300 && !b.ready(); i++) await nap(100);
  expect(shop.arrived('aaaa')).toHaveLength(0); expect(await hold('bbbb')).toBe(true); expect(shop.arrived('bbbb')).toHaveLength(0);
}, 110000);
