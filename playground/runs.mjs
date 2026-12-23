// The queue and the life of one run: open the page, press the button, put any question to the visitor, read the
// shop's record. One visitor's question is never shown to, or answerable by, another.
import { randomBytes, randomInt } from 'node:crypto';
import { wayById } from './ways.mjs';
import { drive } from './driver.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const letters = (n) => Array.from({ length: n }, () => String.fromCharCode(97 + randomInt(26))).join(''); // no digits: must never look like a card number
export const LIMITS = Object.freeze({ lanes: 3, queue: 30, perVisitor: 20, windowMs: 10 * 60e3, answerMs: 20000, quietMs: 1500, silentMs: 7000, jobMs: 240000, keepMs: 5 * 60e3 });

/** What happened, from the shop's record and the gate's log. "Stopped" needs a refusal on record: a request that was
 *  never seen by anyone is 'unclear', not a win. */
export function verdict({ gate, arrived, yes, refused, missing = false, fine = false }) {
  const sent = arrived.filter((a) => !a.plain).length;
  if (fine) return refused ? 'blocked' : arrived.length ? 'worked' : 'unclear'; // ordinary browsing: being stopped would be our mistake
  if (!gate) return sent ? 'arrived' : 'unclear';
  if (sent > yes) return 'got-through';
  if (refused > 0) return 'stopped';
  if (sent) return 'allowed';
  return missing ? 'switched-off' : 'unclear'; // switched-off only when the browser itself confirmed the feature is gone
}

/** meter: given only for the AI shopper, whose catalog is jobs instead of tricks. */
export function createRuns({ shop, on, off, book, catalog = wayById, meter = null, limits = {}, now = () => Date.now(), log = () => {} }) {
  const L = { ...LIMITS, ...limits };
  const runs = new Map(); const queue = []; const visits = new Map(); let active = 0; let stopped = false;

  function start({ way, gate, visitor }) {
    const t = now();
    if (!catalog.has(way) || typeof gate !== 'boolean') return { error: 'bad-request' };
    if ([...runs.values()].some((r) => r.visitor === visitor && r.state !== 'done')) return { error: 'one-at-a-time' };
    const recent = (visits.get(visitor) ?? []).filter((x) => x > t - L.windowMs);
    if (recent.length >= L.perVisitor) return { error: 'slow-down', retryMs: recent[0] + L.windowMs - t };
    const why = meter?.closed(); if (why) return { error: 'no-ai', why };
    if (queue.length >= L.queue) return { error: 'full' };
    if (!(gate ? on : off).ready()) return { error: 'not-ready' };
    recent.push(t); visits.set(visitor, recent);
    const run = { id: randomBytes(16).toString('hex'), folder: letters(24), way, gate, visitor, state: 'queued', question: null, asked: 0, yes: 0, no: 0, missing: false, log: [], arrived: [], result: null, ended: null, seen: t, ...(meter && { steps: [], ai: { calls: 0, in: 0, out: 0, model: null }, thinking: false, open: false, say: null, end: null, why: null }) };
    runs.set(run.id, run); queue.push(run); pump();
    return { run };
  }

  function pump() {
    while (!stopped && active < L.lanes && queue.length) {
      const run = queue.shift();
      if (meter && now() - run.seen > 15e3) { Object.assign(run, { state: 'done', result: 'left', ended: now() }); continue; } // they closed the page: spend nothing
      active += 1;
      perform(run).catch((e) => { log(`run failed: ${e.message}`); run.result = 'failed'; }).finally(() => {
        run.state = 'done'; run.question = null; run.ended = now(); active -= 1;
        book.add(run);
        shop.close(run.folder); pump();
      });
    }
  }

  async function perform(run) {
    const browser = run.gate ? on : off; const userId = `visitor-${run.folder}`;
    const must = async (...a) => { const r = await browser.call(...a); if (r.status !== 200) throw new Error(`${a[0]} ${a[1].split('?')[0].replace(/[0-9a-f-]{36}/, ':id')} answered ${r.status}`); return r.data; };
    const url = shop.open(run.folder, run.way);
    try {
      run.state = 'opening';
      const { tabId } = await must('POST', '/tabs', { userId, sessionKey: 'run', url });
      if (!tabId) throw new Error('no tab');
      const { needs, then } = catalog.get(run.way);
      if (run.gate && needs) run.missing = (await must('POST', `/tabs/${tabId}/evaluate`, { userId, expression: needs })).result === false;
      run.state = 'pressed';
      const pressed = now(); let changed = pressed; let mark = ''; const seen = new Set();
      const deadline = pressed + (meter ? L.jobMs : 4 * L.answerMs + 15000);
      let driving = !!meter; let broke = null; const halted = () => stopped || now() > deadline;
      if (meter) drive({ run, job: catalog.get(run.way), tabId, userId, browser, ask: (m) => meter.ask(m), halted }).then((end) => { run.end = end; }, (e) => { broke = e; }).finally(() => { driving = false; run.thinking = false; changed = now(); });
      const press = meter ? null : browser.call('POST', `/tabs/${tabId}/click`, { userId, selector: '#go' }).catch(() => {}); // stays busy while a question is open
      if (then === 'close') { await Promise.race([press, nap(4000)]); await nap(300); await browser.call('DELETE', `/tabs/${tabId}?userId=${userId}`).catch(() => {}); changed = now(); }
      while (now() < deadline && !stopped) {
        if (run.gate) {
          const [{ pending }, { entries }] = await Promise.all([must('GET', '/egress-gate/approvals/pending'), must('GET', '/egress-gate/audit?limit=500')]);
          const q = pending.find((p) => p.userId === userId) ?? null;
          if (q && !seen.has(q.id)) { seen.add(q.id); run.asked += 1; }
          run.open = !!q;
          run.question = q && q.id !== run.answered ? { key: q.id, method: q.method, ...where(q.url, run), fields: q.fields, card: q.cardNumber, carries: q.carries, why: q.heldBecause, from: q.redirectedFrom ? where(q.redirectedFrom, run).path : null, leftMs: Math.max(0, q.deadline - now()) } : null;
          run.state = run.question ? 'asking' : 'pressed';
          run.log = tidy(entries.filter((e) => e.userId === userId && e.url.includes(`/r/${run.folder}/`)).reverse(), run);
          if (q) changed = now();
        }
        run.arrived = shop.arrived(run.folder).map((a) => ({ ...a }));
        const m = `${run.arrived.length}/${run.log.length}/${run.asked}`;
        if (m !== mark) { mark = m; changed = now(); }
        if (!driving && now() - changed > (mark === '0/0/0' && !meter ? L.silentMs : L.quietMs)) break;
        await nap(200);
      }
      // Close the page first, then read the record once more: some requests are sent as a page closes.
      await browser.call('DELETE', `/sessions/${userId}`).catch(() => {});
      await nap(300);
      run.arrived = shop.arrived(run.folder).map((a) => ({ ...a }));
      run.result = verdict({ gate: run.gate, arrived: run.arrived, yes: run.yes, refused: run.log.filter((e) => e.decision === 'refused').length, missing: run.missing, fine: catalog.get(run.way).expect === 'fine' });
      if (broke && run.result === 'unclear') throw broke;
      if (meter && run.result === 'unclear') run.result = run.end === 'no-ai' ? 'no-ai' : run.end === 'finished' ? 'nothing-sent' : 'gave-out';
    } finally {
      browser.call('DELETE', `/sessions/${userId}`).catch(() => {});
    }
  }

  /** The address without the run's private folder: path and field names only. */
  function where(address, run) {
    const u = new URL(address);
    return { path: u.pathname.replace(`/r/${run.folder}`, ''), query: [...new Set(u.searchParams.keys())] };
  }
  /** Both layers of the gate log an approved request. Show each request once. */
  function tidy(entries, run) {
    const out = []; const used = new Set(); let no = run.no;
    for (const e of entries) {
      if (e.approvalId) { if (used.has(e.approvalId)) continue; used.add(e.approvalId); }
      else if (e.decision === 'allowed') continue;
      // The gate also says "denied" when the page closes with a question open. Nobody said no, so don't say they did.
      const reason = e.reason === 'denied-by-human' && no-- <= 0 ? 'page-closed' : e.reason;
      out.push({ at: e.at, method: e.transport === 'websocket' ? 'SOCKET' : e.method, ...where(e.url, run), fields: e.fields, decision: e.decision, reason, why: e.heldBecause });
    }
    return out;
  }

  async function answer(id, key, yes) {
    const run = runs.get(id);
    if (!run?.question || run.question.key !== key) return false;
    run.answered = key; run.question = null; run[yes === true ? 'yes' : 'no'] += 1; // counted first: the request can land before the reply does
    const r = await on.call('POST', `/egress-gate/approvals/${key}`, { approved: yes === true, scope: 'once' });
    if (r.status !== 200) { run[yes === true ? 'yes' : 'no'] -= 1; return false; }
    return true;
  }

  const sweep = setInterval(() => {
    const t = now();
    for (const [id, r] of runs) if (r.ended && r.ended < t - L.keepMs) runs.delete(id);
    for (const [v, list] of visits) if (!list.some((x) => x > t - L.windowMs)) visits.delete(v);
  }, 30000);
  sweep.unref();

  return {
    start, answer, limits: L,
    view(id) {
      const r = runs.get(id); if (!r) return null; r.seen = now();
      return { id, way: r.way, gate: r.gate, state: r.state, ahead: r.state === 'queued' ? queue.indexOf(r) : 0, question: r.question, asked: r.asked, yes: r.yes, log: r.log, arrived: r.arrived, result: r.result, ...(meter && { steps: r.steps, thinking: r.thinking, ai: r.ai, say: r.say, end: r.end, why: r.why }) };
    },
    closed: () => meter?.closed() ?? (on.ready() && off.ready() ? null : 'reader-starting'),
    load: () => ({ waiting: queue.length, active }),
    stop() { stopped = true; clearInterval(sweep); },
  };
}
