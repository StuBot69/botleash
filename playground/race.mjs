// The repeat-visit race: the same page and question twice, one race at a time, on FastBrowse itself.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PAGES, pageById, shelf } from './pages.mjs';
import { load, save } from './saved.mjs';

export const RACE_LIMITS = Object.freeze({ queue: 12, perVisitor: 6, windowMs: 10 * 60e3, raceMs: 150e3, keepMs: 5 * 60e3, goneMs: 15e3 });

/** FastBrowse in its own process. It gets the meter's address and a throwaway key, and none of our settings. */
export function createReader({ python, fastbrowse, env, log = () => {} }) {
  let child = null; let up = false; let stopping = false; let job = null; let link = null; let tail = '';
  function boot() {
    child = spawn(python, ['-u', fileURLToPath(new URL('./race.py', import.meta.url)), fastbrowse], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, PYTHONDONTWRITEBYTECODE: '1', FASTBROWSE_TEXT_URL: link.url, FASTBROWSE_TEXT_API_KEY: link.key, FASTBROWSE_TEXT_MODEL: 'playground', FASTBROWSE_TEXT_EXTRA: '{}' } });
    child.stdin.on('error', () => {}); child.stderr.on('data', (d) => { tail = (tail + d).slice(-500); });
    createInterface({ input: child.stdout }).on('line', (l) => {
      let e; try { e = JSON.parse(l); } catch { return; }
      if (e.step === 'ready') up = true; else if (job && e.id === job.id) { job.onEvent(e); if (e.step === 'end') { const j = job; job = null; j.done(e); } }
    });
    child.once('error', (e) => { tail = e.message; });
    child.once('close', (code) => { up = false; const j = job; job = null; j?.done({ step: 'end', error: 'reader stopped' }); if (!stopping) { log(`reader stopped with ${code}; restarting. ${tail.trim().split('\n').at(-1)}`); setTimeout(() => { if (!stopping) boot(); }, 5000).unref(); } });
  }
  return {
    start(l) { link = l; boot(); }, ready: () => up && !job,
    up: () => up, pid: () => child?.pid ?? null,
    run: (j, onEvent, ms) => new Promise((ok) => { const t = setTimeout(() => child.kill('SIGKILL'), ms); job = { id: j.id, onEvent, done: (e) => { clearTimeout(t); ok(e); } }; child.stdin.write(`${JSON.stringify(j)}\n`); }),
    async stop() { stopping = true; if (child && child.exitCode === null && child.signalCode === null) { const gone = new Promise((r) => child.once('close', r)); child.stdin.end(); child.kill('SIGTERM'); const t = setTimeout(() => child.kill('SIGKILL'), 4000); await gone; clearTimeout(t); } },
  };
}

const lane = () => ({ step: 'waiting', at: null, ready: null, total: null, chars: null, calls: 0, in: 0, out: 0, how: null, answer: null });
const clean = ({ at, ...l }, now) => ({ ...l, runMs: at === null ? null : now - at }); // our clock is not the visitor's

export function createRaces({ reader, meter, file = null, limits = {}, now = () => Date.now(), log = () => {} }) {
  const L = { ...RACE_LIMITS, ...limits }; const races = new Map(); const queue = []; const visits = new Map(); let active = null; let stopped = false; let home = null; const loads = new Map();
  const { data, broken } = load(file, (d) => good(d?.totals) && d.last && typeof d.last === 'object'); if (broken) log(`race score could not be read, kept as ${file}.bad`);
  const book = data ?? { since: now(), totals: { races: 0, first: 0, repeat: 0, firstMs: 0, repeatMs: 0, noAi: 0 }, last: {} };
  function good(t) { return t && ['races', 'first', 'repeat', 'firstMs', 'repeatMs', 'noAi'].every((k) => Number.isFinite(t[k])); }

  // Our own page, for the race where the price moves. Only this machine can reach it.
  const own = http.createServer((req, res) => { const id = req.url.slice(1); if (req.method !== 'GET' || !loads.has(id)) { res.writeHead(404); return res.end(); } loads.set(id, loads.get(id) + 1); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(shelf(loads.get(id))); });

  const closed = () => meter.closed() ?? (reader.up() ? null : 'reader-starting');
  function start({ page, question, visitor }) {
    const t = now(); const p = pageById.get(page);
    if (!p || !Number.isInteger(question) || !p.questions[question]) return { error: 'bad-request' };
    if ([...races.values()].some((r) => r.visitor === visitor && r.state !== 'done')) return { error: 'one-at-a-time' };
    const recent = (visits.get(visitor) ?? []).filter((x) => x > t - L.windowMs);
    if (recent.length >= L.perVisitor) return { error: 'slow-down', retryMs: recent[0] + L.windowMs - t };
    const why = closed(); if (why) return { error: 'no-ai', why };
    if (queue.length >= L.queue) return { error: 'full' };
    recent.push(t); visits.set(visitor, recent);
    const race = { id: randomBytes(16).toString('hex'), page, question, visitor, state: 'queued', lanes: [lane(), lane()], model: null, result: null, why: null, ended: null, seen: t };
    races.set(race.id, race); queue.push(race); pump(); return { race };
  }
  function pump() {
    while (!stopped && !active && queue.length) {
      const race = queue.shift();
      if (now() - race.seen > L.goneMs) { finish(race, 'left'); continue; } // they closed the page: spend nothing on it
      active = race;
      perform(race).catch((e) => { log(`race failed: ${e.message}`); finish(race, 'failed'); }).finally(() => { active = null; pump(); });
    }
  }
  function finish(race, result, why = null) { Object.assign(race, { state: 'done', result, why, ended: now() }); }

  async function perform(race) {
    const p = pageById.get(race.page); const why = closed(); if (why) return finish(race, 'no-ai', why);
    race.state = 'racing'; const id = randomUUID(); let url = p.url; if (p.trap) { loads.set(id, 0); url = `${home}/${id}`; }
    let n = 0; let from = meter.count(); let bad = null;
    const end = await reader.run({ id, url, question: p.questions[race.question] }, (e) => {
      const l = race.lanes[n]; if (!l) return;
      if (e.step === 'opening' || e.step === 'checking' || e.step === 'reading') { l.at ??= now(); l.step = e.step; if (e.step === 'checking') { l.ready = e.ready; l.chars = e.chars; } return; }
      if (e.step !== 'done') return;
      const c = meter.count(); // counted at the door, not taken from FastBrowse's word
      Object.assign(l, { step: 'done', at: null, total: e.total, ready: e.ready, how: e.how, answer: e.answer === 'NOT_FOUND' || e.answer === 'UNPARSED' ? '' : e.answer, calls: c.calls - from.calls, in: c.in - from.in, out: c.out - from.out });
      if (c.calls > from.calls) race.model = c.model;
      from = c; n += 1; if (e.error) bad = e.error;
    }, L.raceMs);
    loads.delete(id);
    if (bad || end.error || n < 2) { log(`race on ${p.id}: ${bad ?? end.error}`); return finish(race, /text model/.test(bad ?? '') ? 'no-ai' : 'page-failed', meter.closed()); }
    finish(race, 'finished');
    const [a, b] = race.lanes; const t = book.totals;
    t.races += 1; t.first += a.in; t.repeat += b.in; t.firstMs += Math.round(a.total * 1000); t.repeatMs += Math.round(b.total * 1000); if (!b.calls) t.noAi += 1;
    book.last[`${race.page}/${race.question}`] = { at: now(), model: race.model, lanes: race.lanes.map((l) => clean(l, now())) };
    keep();
  }
  function keep() { try { save(file, book); } catch (e) { log(`race score could not be saved: ${e.message}`); } }
  const sweep = setInterval(() => { const t = now(); for (const [id, r] of races) if (r.ended && t - r.ended > L.keepMs) races.delete(id); for (const [v, x] of visits) if (x.at(-1) < t - L.windowMs) visits.delete(v); }, 30e3); sweep.unref();

  return {
    start,
    view(id) { const r = races.get(id); if (!r) return null; r.seen = now(); return { id, page: r.page, question: r.question, state: r.state, ahead: r.state === 'queued' ? queue.indexOf(r) + (active ? 1 : 0) : 0, lanes: r.lanes.map((l) => clean(l, now())), model: r.model, result: r.result, why: r.why }; },
    summary: () => ({ pages: PAGES.map(({ id, name, note, url, trap = false, questions }) => ({ id, name, note, url, trap, questions })), closed: closed(), used: meter.spent().dayShare, since: book.since, totals: book.totals, last: book.last, waiting: queue.length }),
    async open() { await new Promise((ok, no) => { own.once('error', no); own.listen(0, '127.0.0.1', ok); }); home = `http://127.0.0.1:${own.address().port}`; },
    async close() { stopped = true; clearInterval(sweep); own.closeAllConnections(); own.close(); keep(); },
  };
}
