// A visitor, through the public address. Shared by the two live suites, which run side by side.
import { existsSync } from 'node:fs';
import { startPlayground } from '../../playground/server.mjs';
import { settings } from '../../playground/settings.mjs';
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
export async function open(port) {
  if (!existsSync(settings.env.CAMOUFOX_EXECUTABLE ?? '')) throw new Error('Camoufox not found: this test must run, not skip. Set CAMOUFOX_EXECUTABLE.');
  const site = await startPlayground({ ...settings, dataFile: null, race: null, host: '127.0.0.1', port: 0, browserPorts: [port, port + 1], trustProxy: true, limits: { answerMs: 5000, lanes: 4, queue: 200 } });
  let n = 0;
  /** answers: one per question, true or false; anything beyond the list is left to time out. */
  async function visit(way, gate, answers = []) {
    const from = `10.0.${port % 250}.${++n}`; // each run is a different visitor
    const call = async (path, body) => { const r = await fetch(site.url + path, { method: body ? 'POST' : 'GET', headers: { 'x-real-ip': from, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
    let r = await call('/api/runs', { way, gate }); if (r.error) throw new Error(`${way}: ${r.error}`);
    const id = r.id; const seen = new Set();
    while (r.state !== 'done') {
      if (r.question && !seen.has(r.question.key)) { const a = answers[seen.size]; seen.add(r.question.key); if (a !== undefined) await call(`/api/runs/${id}/answer`, { key: r.question.key, yes: a }); }
      await nap(200); r = await call(`/api/runs/${id}`);
    }
    return r;
  }
  return { site, visit, all: (ways, f) => Promise.all(ways.map(async (w) => [w, await f(w)])) };
}
export const NO = Array(6).fill(false); export const YES = Array(6).fill(true);

export const FIRST = (w) => w.featured && w.expect === 'held';
export const RESULT = { held: 'stopped', refused: 'stopped', off: 'switched-off', inert: 'unclear', through: 'got-through', fine: 'worked' };
export const sent = (r) => r.arrived.filter((a) => !a.plain).length;
