// The add-on that holds requests is killed while it is holding one. In real Camoufox the browser then lets go of the
// request, so this checks the second look in hold.js: nothing may reach the shop, and the gate must shut itself down.
import { test, expect } from '@jest/globals';
import { execSync } from 'node:child_process';
import { startShop } from '../../playground/shop.mjs';
import { createBrowser } from '../../playground/browser.mjs';
import { settings } from '../../playground/settings.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
/** The browser's content processes, oldest first. The add-on's is the first one started. */
function contents(root) {
  const rows = execSync('ps -eo pid,ppid,args').toString().split('\n').slice(1).map((l) => { const p = l.trim().split(/\s+/); return { pid: +p[0], parent: +p[1], kind: p.at(-1), n: +p.at(-2) }; });
  const out = []; const walk = (pid) => { for (const r of rows) if (r.parent === pid) { out.push(r); walk(r.pid); } }; walk(root);
  return out.filter((r) => r.kind === 'tab' || r.kind === 'extension').sort((a, b) => a.n - b.n);
}
test.each(['worker', 'shared-worker', 'service-worker', 'got-it'])('%s: the add-on dies while holding it, and it still never arrives', async (way) => {
  const shop = await startShop(); const b = createBrowser({ gate: true, port: 9484, env: settings.env, answerMs: 15000 });
  try {
    await b.start(); const folder = way.replace('-', '') + 'crash'; const userId = `visitor-${folder}`;
    const tab = await b.call('POST', '/tabs', { userId, sessionKey: 'run', url: shop.open(folder, way) }); expect(tab.status).toBe(200);
    b.call('POST', `/tabs/${tab.data.tabId}/click`, { userId, selector: '#go' }).catch(() => {});
    let held = 0; for (let i = 0; i < 100 && !held; i++) { await nap(100); held = (await b.call('GET', '/egress-gate/approvals/pending')).data.pending.length; }
    expect(held).toBe(1); const first = b.pid(); process.kill(contents(first)[0].pid, 'SIGKILL');
    // Proof that it was the add-on that died: the demo replaces the whole browser only for that.
    for (let i = 0; i < 150 && b.pid() === first; i++) await nap(100);
    expect(b.pid()).not.toBe(first); await nap(2000);
    expect(shop.arrived(folder)).toEqual([]);
  } finally { await b.stop(); await shop.stop(); }
}, 90000);
