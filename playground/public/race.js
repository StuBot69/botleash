/* The page only shows what the server says. Everything from the server goes in as text, never as markup. */
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const num = (n) => n.toLocaleString(); const secs = (ms) => (ms / 1000).toFixed(1);
let info = null; let page = null; let question = 0; let busy = false; let raf = 0;
const lanes = [...document.querySelectorAll('.visit')].map((v) => Object.fromEntries([...v.querySelectorAll('[data-f]')].map((e) => [e.dataset.f, e])));

const HOW = {
  'first read': 'The AI read the page.',
  'passage unchanged': 'The passage was still there. The AI wasn’t called.',
  'changed lines': 'Something changed, so the AI read only the changed lines.',
  'full read': 'The passage had changed, so the AI read the page again.',
  'order changed, full read': 'The order had changed, so the AI read the page again.',
  'new lines on the subject, full read': 'New lines on the same subject, so the AI read the page again.',
  'another day, full read': 'It’s a new day, so the AI read the page again.',
};
const STEP = { waiting: 'Waiting', opening: 'Opening the page…', checking: 'Page open. Checking it…', reading: 'The AI is reading…' };
const CLOSED = {
  'day-budget': 'Today’s AI budget is spent, so there are no new races until midnight UTC.', 'total-budget': 'The AI budget for this demo is spent, so there are no new races.',
  'switched-off': 'We’ve switched the AI off for now, so there are no new races.', 'not-set-up': 'The AI isn’t connected here, so there are no new races.',
  'spending-unknown': 'We can’t confirm what the AI has cost, so it stays off until we’ve looked.', resting: 'The AI is busy. Try again in a minute.', 'reader-starting': 'The reader is starting. Try again in a moment.',
};
const ERRORS = { 'one-at-a-time': 'You already have a race running. Give it a moment.', full: 'It’s packed right now, so we’re not starting new races. Try again in a few minutes.' };
const percent = (a, b) => Math.round((1 - b / a) * 100);
const than = (a, b, less, more) => { const p = percent(a, b); return p > 0 ? `${p}% ${less}` : p < 0 ? `${-p}% ${more}` : `the same ${more.split(' ').at(-1)}`; };

function draw(r, ran = 0) {
  const time = (l) => l.total !== null ? l.total * 1000 : l.runMs === null ? 0 : l.runMs + ran;
  const longest = Math.max(1000, ...r.lanes.map(time));
  r.lanes.forEach((l, i) => {
    const f = lanes[i]; const ms = time(l); const open = l.ready === null ? ms : Math.min(ms, l.ready * 1000);
    f.in.textContent = l.step === 'done' ? num(l.in) : '–'; f.time.textContent = secs(ms);
    f.page.style.width = `${open / longest * 100}%`; f.ai.style.width = `${(ms - open) / longest * 100}%`;
    f.step.textContent = l.step === 'done' ? (i && l.how === 'first read' ? 'FastBrowse couldn’t tie the first answer to one exact spot, so it kept nothing. The AI read the page again.' : HOW[l.how] ?? 'Finished.') : STEP[l.step];
    f.answer.textContent = l.step === 'done' ? l.answer || 'It couldn’t find the answer.' : '';
  });
}
const blank = () => ({ lanes: [0, 1].map(() => ({ step: 'waiting', runMs: null, total: null, ready: null, in: 0 })) });
const verdict = ([a, b]) => `Second visit: ${a.in ? than(a.in, b.in, 'fewer tokens', 'more tokens') : 'no comparison'}, ${than(a.total, b.total, 'less time', 'more time')}.${a.answer && b.answer && a.answer !== b.answer ? (page.trap ? ' The price moved, and it noticed.' : ' The two answers are worded differently.') : page.trap && a.answer === b.answer ? ' The price moved and it missed it. That’s a bug: please report it.' : ''}`;

function pick(p, q = 0) {
  if (busy) return; page = p; question = q; for (const b of $('ways').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.id === p.id));
  $('name').textContent = p.name; $('note').replaceChildren(p.note); if (p.url) { const a = el('a', 'see the page'); a.href = p.url; a.rel = 'noreferrer'; $('note').append('. You can ', a, '.'); } else $('note').append('.');
  $('questions').replaceChildren(el('legend', 'Question'), ...p.questions.map((text, i) => { const l = el('label'); const b = el('input'); b.type = 'radio'; b.name = 'q'; b.checked = i === q; b.disabled = busy; b.onchange = () => pick(p, i); l.append(b, el('span', text)); return l; }));
  rest();
}
/** At rest: an empty track, or, when the AI is off, the last real race, clearly dated. */
function rest() {
  const last = info.last[`${page.id}/${question}`]; const shut = info.closed;
  $('closed').hidden = !shut; $('go').disabled = busy || !!shut; $('result').textContent = ''; $('record').textContent = '';
  if (shut) $('closed').textContent = `${CLOSED[shut] ?? 'No new races right now.'}${last ? ` Below is the last real race on this question, from ${new Date(last.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.` : ''}`;
  if (shut && last) { draw(last); $('result').textContent = verdict(last.lanes); $('record').textContent = `Recorded earlier. AI: ${last.model}`; } else draw(blank());
}
function totals() {
  const t = info.totals;
  $('score').textContent = t.races ? `${num(t.races)} ${t.races === 1 ? 'race' : 'races'} so far. Second visits: ${than(t.first, t.repeat, 'fewer tokens', 'more tokens')}, ${than(t.firstMs, t.repeatMs, 'less time', 'more time')}. AI budget used today: ${Math.ceil(info.used * 100)}%` : '';
}
let mine = { n: 0, tokens: 0, ms: 0 }; try { const m = JSON.parse(sessionStorage.getItem('races')); if (m && Number.isFinite(m.n) && Number.isFinite(m.tokens) && Number.isFinite(m.ms)) mine = m; } catch { /* start fresh */ }
function tally() {
  $('mine').textContent = mine.n ? `${num(mine.n)} ${mine.n === 1 ? 'race' : 'races'}. Second visits ${mine.tokens < 0 ? 'cost' : 'saved'} ${num(Math.abs(mine.tokens))} tokens and ${(mine.ms < 0) === (mine.tokens < 0) ? '' : mine.ms < 0 ? 'cost ' : 'saved '}${secs(Math.abs(mine.ms))} seconds.` : 'None yet.';
  $('reset').hidden = !mine.n; try { sessionStorage.setItem('races', JSON.stringify(mine)); } catch { /* private mode */ }
}
$('reset').onclick = () => { mine = { n: 0, tokens: 0, ms: 0 }; tally(); };
const refresh = async () => { const r = await fetch('/api/race'); info = await r.json(); if (!info.pages) throw new Error(); totals(); };
const sorry = (e) => { $('result').textContent = e.error === 'slow-down' ? `That’s a lot of races. You can run more in about ${Math.ceil(e.retryMs / 60000)} min.` : e.error === 'no-ai' ? CLOSED[e.why] ?? 'The AI didn’t answer, so this one doesn’t count. Try again.' : ERRORS[e.error] ?? 'Something went wrong on our side. Try again.'; delete $('result').dataset.tone; };

async function race() {
  if (busy) return; busy = true; const was = [page, question]; let end = null; let live = null; let got = 0; let quiet = false;
  $('go').disabled = true; for (const b of document.querySelectorAll('#ways button,#questions input')) b.disabled = true;
  $('record').textContent = ''; draw(blank()); $('result').textContent = 'Starting…';
  const tick = () => { if (live) draw(live, performance.now() - got); raf = requestAnimationFrame(tick); };
  try {
    const s = await fetch('/api/races', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page: page.id, question }) }); let r = await s.json(); let misses = 0;
    if (r.error) end = r; else for (tick(); ;) {
      live = r; got = performance.now(); $('result').textContent = r.state === 'queued' ? `In the queue: ${r.ahead} ahead of you. Races run one at a time.` : '';
      if (r.state === 'done') break;
      await new Promise((ok) => setTimeout(ok, r.state === 'queued' ? 1500 : 400));
      try { const n = await fetch(`/api/races/${r.id}`); if (n.status === 404) throw Object.assign(new Error(), { gone: true }); if (!n.ok) throw new Error(); r = await n.json(); misses = 0; } catch (e) { if (e.gone || ++misses > 8) { end = {}; break; } }
    }
    cancelAnimationFrame(raf); if (!end) draw(r);
    if (end) { sorry(end); quiet = true; } else if (r.result === 'finished') {
      $('result').textContent = verdict(r.lanes); $('result').dataset.tone = r.lanes[1].in < r.lanes[0].in ? 'good' : '';
      $('record').textContent = `AI: ${r.model}. Called ${r.lanes[0].calls === 1 ? 'once' : `${r.lanes[0].calls} times`} on the first visit, ${['not at all', 'once', 'twice'][r.lanes[1].calls] ?? `${r.lanes[1].calls} times`} on the second.`;
      mine.n += 1; mine.tokens += r.lanes[0].in - r.lanes[1].in; mine.ms += Math.round((r.lanes[0].total - r.lanes[1].total) * 1000); tally();
    } else { quiet = true; if (r.result === 'page-failed') $('result').textContent = 'That website didn’t load properly for us, so this one doesn’t count. Try another page.'; else sorry({ error: r.result === 'no-ai' ? 'no-ai' : null, why: r.why }); }
  } catch { sorry({}); } finally {
    cancelAnimationFrame(raf); busy = false; [page, question] = was;
    for (const b of document.querySelectorAll('#ways button,#questions input')) b.disabled = false;
    await refresh().catch(() => {}); $('go').disabled = !!info.closed; if (quiet && info.closed) rest();
  }
}
$('go').onclick = race; tally();
refresh().then(() => {
  const box = el('div', null, 'first'); for (const p of info.pages) { const b = el('button', p.name); b.type = 'button'; b.dataset.id = p.id; b.onclick = () => pick(p); box.append(b); }
  $('ways').replaceChildren(el('h2', 'Pick a page'), box); pick(info.pages[0]);
  setInterval(() => { if (!busy && !document.hidden) { const shut = info.closed; refresh().then(() => { if (!busy && info.closed !== shut) rest(); }).catch(() => {}); } }, 15000);
}).catch(() => { $('closed').hidden = false; $('closed').textContent = CLOSED['not-set-up']; });
