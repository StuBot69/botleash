// One private browser server, gate on or gate off, with its own throwaway settings. Restarted if it dies.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, openSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LISTED } from './ways.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const nap = (ms) => new Promise((r) => setTimeout(r, ms));

export function createBrowser({ gate, port, env, answerMs, log = () => {} }) {
  const api = `http://127.0.0.1:${port}`;
  const key = randomBytes(24).toString('hex');
  const dir = mkdtempSync(join(tmpdir(), `playground-${gate ? 'on' : 'off'}-`));
  let child = null; let stopping = false; let ready = false; let starting = null; let looking = false;
  const off = { enabled: false };
  writeFileSync(join(dir, 'details.json'), JSON.stringify(LISTED), { mode: 0o600 });
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    newPageTimeoutMs: 15000, interactive: { mode: 'off' },
    plugins: {
      youtube: off, persistence: off, vnc: off,
      'egress-gate': { enabled: gate, mode: 'ask', browserWide: true, approvals: 'web', timeoutMs: answerMs, detailsFile: join(dir, 'details.json'), adviser: off },
    },
  }));

  async function call(method, path, body, ms = 45000) {
    const r = await fetch(api + path, { method, signal: AbortSignal.timeout(ms), headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: body && JSON.stringify(body) });
    const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  }

  async function boot() {
    const out = openSync(join(dir, 'server.log'), 'w');
    // Only what the browser needs. The playground's own environment may hold keys, so it is not passed on.
    child = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', out, out], env: {
      ...env, CAMOFOX_PORT: String(port), CAMOFOX_BIND_HOST: '127.0.0.1', CAMOFOX_CONFIG_PATH: join(dir, 'config.json'),
      CAMOFOX_ACCESS_KEY: key, CAMOFOX_API_KEY: key, CAMOFOX_CRASH_REPORT_ENABLED: 'false',
      CAMOFOX_PROFILE_DIR: join(dir, 'profiles'), CAMOFOX_COOKIES_DIR: join(dir, 'cookies'), CAMOFOX_UPLOADS_DIR: join(dir, 'uploads'), CAMOFOX_TRACES_DIR: join(dir, 'traces'),
    } });
    closeSync(out);
    const mine = child;
    mine.once('exit', (code) => { ready = false; if (!stopping) { log(`browser (gate ${gate ? 'on' : 'off'}) stopped with ${code}; restarting`); setTimeout(() => { if (!stopping) starting = boot().catch((e) => log(e.message)); }, 2000); } });
    for (let i = 0; i < 180 && mine.exitCode === null && !stopping; i++) {
      try { if ((await call('GET', '/health', null, 2000)).status === 200) { await check(); ready = true; return; } } catch (e) { if (e.fatal) { mine.kill('SIGKILL'); throw e; } }
      await nap(500);
    }
    if (!stopping) throw new Error(`browser (gate ${gate ? 'on' : 'off'}) did not start; see ${join(dir, 'server.log')}`);
  }

  // Never trust the label: ask the server whether the gate is really there (or really not).
  async function check() {
    const { status, data } = await call('GET', '/egress-gate/stats', null, 5000);
    const right = gate ? status === 200 && data.approvalsBy === 'web' && data.mode === 'ask' : status === 404;
    if (!right) throw Object.assign(new Error(`gate should be ${gate ? 'on' : 'off'} and is not (stats answered ${status})`), { fatal: true });
  }

  // If the gate's add-on ever crashes, the gate refuses everything until it has a new browser. Give it one.
  const watch = gate ? setInterval(async () => {
    if (!ready || stopping || looking) return; looking = true; const mine = child;
    try { const { data } = await call('GET', '/egress-gate/armed', null, 5000); if (data?.browserWide?.restarted && mine === child) { log('the hold was restarted by the browser; starting a new one'); ready = false; mine.kill('SIGKILL'); } } catch { /* busy, or already going down */ } finally { looking = false; }
  }, 2000) : null;
  watch?.unref();

  return {
    gate, call,
    start: () => (starting ??= boot()),
    ready: () => ready,
    pid: () => child?.pid ?? null,
    async stop() {
      stopping = true; ready = false; clearInterval(watch);
      if (child && child.exitCode === null && child.signalCode === null) {
        const gone = new Promise((r) => child.once('exit', r));
        child.kill('SIGTERM');
        await Promise.race([gone, nap(6000)]);
        if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await gone; }
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
