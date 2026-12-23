/** What do the private details list and "ask on a new site" cost on ordinary pages? Two private browser servers, the same
 *  real websites, turn about: gate as it was, and gate with both features on (made-up details). New-site questions are
 *  answered "yes, this session"; everything else No. Prints questions by kind and page-open times.
 *
 *    CAMOUFOX_EXECUTABLE=... node probes/measure_ordinary_pages.mjs [PORT] [ROUNDS]     (uses PORT and PORT+1) */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, openSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const PORT = Number(process.argv[2] ?? 9471); const ROUNDS = Number(process.argv[3] ?? 2); const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const SITES = ['https://www.bbc.co.uk/news', 'https://en.wikipedia.org/wiki/Oak', 'https://www.gov.uk/browse/driving', 'https://www.theguardian.com/uk', 'https://github.com/nodejs/node', 'https://developer.mozilla.org/en-US/docs/Web/HTTP', 'https://news.ycombinator.com/', 'https://www.nhs.uk/conditions/', 'https://stackoverflow.com/questions', 'https://www.python.org/'];
const DETAILS = { email: 'sam@example.com', phone: '07700 900123', postcode: 'ZZ99 9ZZ', address: '1 Example Street, Exampletown', name: 'Sam Example' };
const dirs = []; const kids = [];
async function serve(port, extra) {
  const dir = mkdtempSync(join(tmpdir(), 'ordinary-')); dirs.push(dir); writeFileSync(join(dir, 'details.json'), JSON.stringify(DETAILS), { mode: 0o600 });
  const off = { enabled: false }; const more = extra ? { detailsFile: join(dir, 'details.json'), rules: { askNewSites: true } } : {};
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ interactive: { mode: 'off' }, plugins: { youtube: off, persistence: off, vnc: off, 'egress-gate': { enabled: true, mode: 'ask', browserWide: true, approvals: 'web', timeoutMs: 8000, diaryDir: dir, adviser: off, ...more } } }));
  const out = openSync(join(dir, 'log'), 'w'); const { PATH, HOME, TMPDIR, CAMOUFOX_EXECUTABLE } = process.env;
  kids.push(spawn(process.execPath, ['server.js'], { stdio: ['ignore', out, out], env: { PATH, HOME, TMPDIR, CAMOUFOX_EXECUTABLE, CAMOFOX_PORT: String(port), CAMOFOX_BIND_HOST: '127.0.0.1', CAMOFOX_CONFIG_PATH: join(dir, 'config.json'), CAMOFOX_CRASH_REPORT_ENABLED: 'false', CAMOFOX_PROFILE_DIR: join(dir, 'p'), CAMOFOX_COOKIES_DIR: join(dir, 'c'), CAMOFOX_UPLOADS_DIR: join(dir, 'u'), CAMOFOX_TRACES_DIR: join(dir, 't') } }));
  const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { ok: r.ok, data: await r.json().catch(() => null) }; };
  for (let i = 0; i < 60; i++) { try { if ((await call('GET', '/health')).ok) break; } catch { /* not up yet */ } await nap(300); }
  const me = { call, times: {}, asked: {}, fails: [] }; const done = new Set();
  me.timer = setInterval(async () => {
    const { data } = await call('GET', '/egress-gate/approvals/pending').catch(() => ({})); for (const q of data?.pending ?? []) {
      if (done.has(q.id)) continue; done.add(q.id); const kind = q.newSite ? 'new site' : q.carries?.length ? `details: ${q.carries}` : 'sends data'; me.asked[kind] = (me.asked[kind] ?? 0) + 1; if (kind.startsWith('details')) me.fails.push(`${kind} ${new URL(q.url).host}`);
      call('POST', `/egress-gate/approvals/${q.id}`, { approved: Boolean(q.newSite), scope: q.newSite ? 'session' : 'once' }).catch(() => {});
    }
  }, 40);
  await call('POST', '/tabs', { userId: 'warm', sessionKey: 's', url: 'about:blank' }); return me;
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
try {
  const both = await Promise.all([serve(PORT, false), serve(PORT + 1, true)]);
  for (let round = 0; round < ROUNDS; round++) for (const [i, url] of SITES.entries()) for (const k of (i + round) % 2 ? [1, 0] : [0, 1]) {
    const s = both[k]; const t = performance.now(); const { ok, data } = await s.call('POST', '/tabs', { userId: 'm', sessionKey: 's', url }); const ms = performance.now() - t;
    if (!ok) { s.fails.push(`${url}: ${JSON.stringify(data).slice(0, 100)}`); continue; }
    (s.times[round] ??= []).push(ms); await nap(700); await s.call('DELETE', `/tabs/${data.tabId}?userId=m`);
  }
  for (const [k, name] of [[0, 'gate as it was'], [1, 'details + new sites on']]) console.log(JSON.stringify({ name, medianMsByRound: Object.values(both[k].times).map((t) => Math.round(median(t))), opened: Object.values(both[k].times).flat().length, questions: both[k].asked, problems: both[k].fails }));
  both.forEach((s) => clearInterval(s.timer));
} finally { kids.forEach((k) => k.kill('SIGTERM')); await nap(3000); kids.forEach((k) => k.exitCode ?? k.kill('SIGKILL')); dirs.forEach((d) => rmSync(d, { recursive: true, force: true })); }
process.exit(0);
