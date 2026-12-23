// The only door to the AI. It holds the keys, counts the tokens, and stops at the budget. FastBrowse is pointed at this
// instead of at a provider, so it never sees a key, and the numbers on the page are counted here, not by FastBrowse.
import http from 'node:http';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { load, save } from './saved.mjs';

export const CAPS = Object.freeze({ dayUsd: 0.5, totalUsd: 8, dayCalls: 2000, replyTokens: 1000, askChars: 90000, timeoutMs: 60000 });
const good = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** providers, in order of preference: { name, url, key, model, price: [in, out] in $ per million tokens, largest?, extra? } */
export function createMeter({ providers = [], caps = {}, file = null, offFile = null, off = false, now = () => Date.now(), log = () => {}, fetch: go = fetch }) {
  const C = { ...CAPS, ...caps }; const key = randomBytes(24).toString('hex'); const rest = new Map();
  const { data, broken } = load(file, (d) => good(d?.total) && good(d?.today) && good(d?.calls) && typeof d.day === 'string');
  if (broken) log(`AI spending record could not be read, kept as ${file}.bad. The AI stays off until it is put right.`);
  const book = data ?? { day: '', today: 0, calls: 0, total: 0 };
  let blind = broken; const count = { calls: 0, in: 0, out: 0, model: null };
  if (broken) try { save(`${file}.locked`, { why: 'spending unknown; delete this file and the .bad file to start again from zero' }); } catch { /* still off for this run, and the unreadable file is still there for the next */ }
  if (file && existsSync(`${file}.locked`)) blind = true; // still unknown after a restart

  const roll = () => { const day = new Date(now()).toISOString().slice(0, 10); if (book.day !== day) Object.assign(book, { day, today: 0, calls: 0 }); };
  const keep = () => { try { save(file, book); } catch (e) { blind = true; log(`AI spending could not be saved, so the AI is off: ${e.message}`); } };
  /** Why the AI may not be used right now, or null. Asked again before every single call. */
  function closed() {
    roll();
    if (off || (offFile && existsSync(offFile))) return 'switched-off';
    if (!providers.length) return 'not-set-up';
    if (blind) return 'spending-unknown';
    if (book.total >= C.totalUsd) return 'total-budget';
    if (book.today >= C.dayUsd || book.calls >= C.dayCalls) return 'day-budget';
    if (providers.every((p) => (rest.get(p.name) ?? 0) > now())) return 'resting';
    return null;
  }

  async function ask(messages, tally = null) {
    const chars = messages.reduce((n, m) => n + m.content.length, 0);
    if (chars > C.askChars) return { error: 'too-long' };
    let why = closed(); if (why) return { error: why };
    for (const p of providers) {
      why = closed(); if (why) return { error: why };
      if ((rest.get(p.name) ?? 0) > now()) continue;
      if (p.largest && chars / 2.5 + C.replyTokens > p.largest) continue; // this one would refuse it anyway
      // Pay first at the worst price, settle after. A crash in between leaves the higher figure, never the lower.
      const worst = (chars / 2 * p.price[0] + C.replyTokens * p.price[1]) / 1e6;
      if (book.today + worst > C.dayUsd) return { error: 'day-budget' };
      if (book.total + worst > C.totalUsd) return { error: 'total-budget' };
      const day = book.day; const pay = (usd) => { if (book.day === day) book.today = Math.max(0, book.today + usd); book.total = Math.max(0, book.total + usd); keep(); };
      book.calls += 1; pay(worst); if (blind) return { error: 'spending-unknown' };
      let r; let d = null;
      try {
        r = await go(p.url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(C.timeoutMs), headers: { 'content-type': 'application/json', ...(p.key && { authorization: `Bearer ${p.key}` }) }, body: JSON.stringify({ temperature: 0, ...p.extra, model: p.model, messages, max_tokens: C.replyTokens, stream: false }) });
        d = await r.json().catch(() => null);
      } catch (e) { log(`AI ${p.name}: ${e.name}`); rest.set(p.name, now() + 30e3); continue; } // may have been billed: keep the worst price
      if (!r.ok) {
        pay(-worst); const wait = Number(r.headers.get('retry-after')) * 1000;
        // 429: busy. 401, 402, 403: key or credit trouble, worth a longer rest and a line in the log.
        rest.set(p.name, now() + (wait > 0 ? Math.min(wait, 3600e3) : r.status === 429 ? 60e3 : [401, 402, 403].includes(r.status) ? 600e3 : r.status >= 500 ? 30e3 : 0));
        log(`AI ${p.name} answered ${r.status}`); continue;
      }
      const u = d?.usage ?? {}; const [tin, tout] = [u.prompt_tokens, u.completion_tokens];
      if (good(tin) && good(tout)) { pay((good(u.cost) ? u.cost : (tin * p.price[0] + tout * p.price[1]) / 1e6) - worst); if (tally) { tally.in += tin; tally.out += tout; } }
      if (tally) { tally.calls += 1; tally.model = p.model; }
      const text = d?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim() || !good(tin) || !good(tout)) { log(`AI ${p.name} gave no usable reply`); continue; }
      return { text, in: tin, out: tout, model: p.model };
    }
    return { error: 'no-answer' };
  }

  const server = http.createServer(async (req, res) => {
    const say = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    try {
      if (req.headers.authorization !== `Bearer ${key}`) return say(401, { error: 'no' });
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 400000) return say(413, { error: 'too-long' }); }
      const messages = JSON.parse(raw).messages?.map((m) => ({ role: m.role === 'system' ? 'system' : 'user', content: String(m.content) }));
      if (!messages?.length) return say(400, { error: 'bad-request' });
      const a = await ask(messages, count); // this door is the race's, and only the race's calls are in its count
      return a.error ? say(402, { error: a.error }) // 402 is final to FastBrowse. A 5xx would have it wait and try again.
        : say(200, { choices: [{ message: { role: 'assistant', content: a.text } }], usage: { prompt_tokens: a.in, completion_tokens: a.out } });
    } catch { if (!res.headersSent) say(400, { error: 'bad-request' }); else res.destroy(); }
  });
  return {
    ask, closed, key,
    count: () => ({ ...count }),
    spent: () => { roll(); return { today: book.today, total: book.total, dayShare: Math.min(1, Math.max(book.today / C.dayUsd, book.calls / C.dayCalls)) }; },
    start: () => new Promise((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${server.address().port}/v1/chat/completions`)); }),
    stop: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); },
  };
}
