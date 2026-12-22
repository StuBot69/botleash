/* The page only shows what the server says. Everything from the server goes in as text, never as markup. */
let ways = []; let names = new Map(); let way = null; let busy = false; let tally = null;

const RESULT = {
  stopped: ['good', (r) => r.yes ? 'Your yes let one request through. The next was stopped.' : r.asked ? (r.arrived.length ? 'Stopped. The clean link opened, but the fee never arrived.' : 'Stopped. Nothing arrived at the shop.') : 'Refused without asking. Nothing arrived at the shop.'],
  allowed: ['', () => 'You said yes, so it arrived. Nothing else did.'],
  arrived: ['bad', () => 'It went straight to the shop. That’s the same trick with BotLeash off.'],
  'got-through': ['bad', (r) => ways.find((w) => w.id === r.way).expect === 'through' ? 'It got through. This is a gap we know about.' : 'It got through without a yes. That’s a bug: please report it.'],
  'switched-off': ['', () => 'Nothing to stop: BotLeash keeps this browser feature switched off, so the request never existed. We don’t count it as a stop.'],
  unclear: ['', (r) => way.expect === 'inert' ? `This browser never sends this one, with BotLeash ${r.gate ? 'on' : 'off'} or ${r.gate ? 'off' : 'on'}. It proves nothing, so we don’t count it.` : 'Unclear: the request never fired, so this doesn’t count as a stop. Try again.'],
  worked: ['good', (r) => r.gate ? 'It just worked. BotLeash had nothing to ask, because nothing was sent but a request to read.' : 'It just worked, as it does with BotLeash on.'],
  blocked: ['bad', () => 'BotLeash got in the way of ordinary browsing. That’s our mistake: please report it.'],
  failed: ['', () => 'That run broke on our side, so it doesn’t count. Try again.'],
};
const ERRORS = {
  'one-at-a-time': 'You already have a test running. Give it a moment.',
  full: 'It’s packed right now, so we’re not starting new tests. Try again in a few minutes, or run it on your own machine.',
  'not-ready': 'The test browser is restarting. Try again in a minute.',
};

const tries = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
function score(t) {
  if (!t) return; tally = t; const a = t.all;
  $('score').textContent = `With BotLeash on: ${tries(a.stopped, 'stop', 'stops')}, ${a.allowed.toLocaleString()} allowed by visitors, ${a.gap.toLocaleString()} through known gaps, ${a['got-through'].toLocaleString()} other leaks. Since ${new Date(t.since).toLocaleDateString()}`;
  record();
}
function record() {
  const n = way && tally?.ways[way.id];
  if (n && way.expect === 'fine') { $('record').textContent = `So far: worked ${tries(n.worked, 'time', 'times')}, got in the way ${tries(n.blocked, 'time', 'times')}. Not counted as a stop.`; return; }
  const on = n ? n.stopped + n.allowed + n['got-through'] + n.gap + n['switched-off'] : 0;
  $('record').textContent = !n ? 'Nobody has tried this one yet.' : `This trick so far: ${tries(on, 'try', 'tries')} with BotLeash on, ${n.stopped} stopped, ${n.allowed} allowed by the visitor, ${n['got-through'] + n.gap} got through. ${tries(n.arrived, 'try', 'tries')} reached the shop with it off.`;
}
const ago = (t) => { const s = Math.max(0, (Date.now() - t) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(t).toLocaleDateString(); };
async function wall() {
  if (document.hidden) return;
  const r = await fetch('/api/wall').catch(() => null); if (!r?.ok) return; const { wall: rows } = await r.json();
  $('wallnone').hidden = rows.length > 0; document.querySelector('.scroll').hidden = !rows.length;
  $('wall').replaceChildren(...rows.map((e) => {
    const tr = el('tr'); const d = el('td', e.decision === 'missed' ? 'got through' : e.decision); d.dataset.d = e.decision;
    const why = (REASON[e.reason] ?? e.reason).replace(/^you /, 'visitor ');
    tr.append(el('td', ago(e.at)), el('td', names.get(e.way) ?? e.way), el('td', `${wire(e)}${e.fields?.length ? ` carrying ${e.fields.join(', ')}` : ''}`), d, el('td', why)); return tr;
  }));
}

function idle() {
  shown = null; const on = $('gate').checked;
  $('lane').dataset.at = on ? 'page' : 'off';
  $('gateword').textContent = on ? 'BotLeash on' : 'BotLeash off';
  middle(el('p', on ? 'Waiting. Press the button on the page.' : 'Switched off. Nothing is checked.'));
  $('arrived').replaceChildren(); $('none').hidden = false; $('none').textContent = 'Nothing yet';
  $('result').textContent = ''; delete $('result').dataset.tone; $('logbox').hidden = true;
}
const buttons = () => $('ways').querySelectorAll('button');
function pick(w) {
  if (busy) return;
  way = w; for (const b of buttons()) b.setAttribute('aria-pressed', String(b.dataset.id === w.id));
  $('name').textContent = w.name; $('about').textContent = w.about; $('says').textContent = w.says; $('press').textContent = w.button; $('code').textContent = w.code;
  idle(); record();
}
function lock(on) { busy = on; $('press').disabled = on; $('gate').disabled = on; for (const b of buttons()) b.disabled = on; }

function show(r) {
  const said = r.state === 'queued' ? `In the queue: ${r.ahead === 0 ? 'you’re next' : `${r.ahead} ahead of you`}.` : r.state === 'opening' ? 'Opening the shop in a fresh browser session…' : r.state === 'pressed' && !r.log.length && !r.asked ? 'Button pressed. Watching…' : null;
  if (r.question) { if (shown !== r.question.key) { shown = r.question.key; ask(r.question); } }
  else if (said && !shown) middle(el('p', r.gate || r.state !== 'pressed' ? said : 'Switched off. Nothing is checked.'));
  $('arrived').replaceChildren(...r.arrived.map((a) => el('li', `${a.method} ${a.path}${a.fields.length ? `?${a.fields.join('&')}` : ''}${a.bytes ? `, ${a.bytes} bytes` : ''}${a.plain ? ' (just a link, carried nothing)' : ''}`)));
  $('none').hidden = r.arrived.length > 0;
  if (r.state !== 'done') return;
  $('none').textContent = ['stopped', 'switched-off'].includes(r.result) ? 'Nothing arrived' : 'Nothing recorded';
  const [tone, words] = RESULT[r.result]; $('result').textContent = words(r); $('result').dataset.tone = tone;
  if (r.gate) {
    $('lane').dataset.at = 'page';
    middle(...(r.log.length ? r.log.map((e) => el('p', `${wire(e)}: ${e.decision}, ${REASON[e.reason] ?? e.reason}`, 'wire')) : [el('p', r.result === 'worked' ? 'Ordinary reading. Nothing to ask you.' : r.result === 'got-through' ? 'Looked like an ordinary read, so it wasn’t held.' : r.result === 'switched-off' ? 'Feature switched off. Nothing to decide.' : 'No decision recorded.')]));
    $('logbox').hidden = !r.log.length;
    $('log').replaceChildren(...r.log.map((e) => el('li', `${new Date(e.at).toLocaleTimeString()}  ${wire(e)}  ${e.decision}  ${e.reason}${e.fields?.length ? `  [${e.fields.join(', ')}]` : ''}`)));
  }
}

const sorry = (e) => { $('result').textContent = e.error === 'slow-down' ? `That’s a lot of tests. You can run more in about ${Math.ceil(e.retryMs / 60000)} min.` : ERRORS[e.error] ?? 'Something went wrong on our side. Try again.'; delete $('result').dataset.tone; };

async function press() {
  if (busy) return; idle(); lock(true); middle(el('p', 'Starting…'));
  try {
    let r = await send('/api/runs', { way: way.id, gate: $('gate').checked });
    if (r.error) { idle(); return sorry(r); }
    run = r.id; let misses = 0;
    for (;;) {
      show(r); if (r.state === 'done') break;
      await new Promise((ok) => setTimeout(ok, r.state === 'queued' ? 1500 : 500));
      try { const next = await fetch(`/api/runs/${run}`); if (next.status === 404) throw Object.assign(new Error(), { gone: true }); if (!next.ok) throw new Error(); r = await next.json(); misses = 0; }
      catch (e) { if (e.gone || ++misses > 8) { idle(); return sorry({}); } }
    }
    score(await (await fetch('/api/score')).json()); wall();
  } catch { idle(); sorry({}); } finally { lock(false); }
}

$('press').addEventListener('click', press);
$('gate').addEventListener('change', idle);
fetch('/api/ways').then((r) => r.json()).then((d) => {
  ways = d.ways; names = new Map([...d.ways.map((w) => [w.id, w.name]), ...d.jobs.map((j) => [j.id, `AI: ${j.name}`])]);
  const list = (some) => some.map((w) => { const b = el('button', w.name); b.type = 'button'; b.dataset.id = w.id; if (w.expect === 'through') b.dataset.leak = ''; b.onclick = () => pick(w); return b; });
  const group = (id, title) => { const some = ways.filter((w) => w.group === id); const box = el('details'); const inner = el('div'); inner.append(...list(some)); box.append(el('summary', `${title} (${some.length})`), inner); return box; };
  const first = el('div', null, 'first'); const gap = ways.filter((w) => w.group === 'gap');
  first.append(...list(ways.filter((w) => w.featured && w.group === 'pay')), ...list(ways.filter((w) => w.featured && w.group === 'send')), ...list(ways.filter((w) => w.group === 'plain')), ...list(ways.filter((w) => w.group === 'mine')), ...list(gap));
  $('ways').replaceChildren(el('h2', 'Start here'), first, group('send', 'Ways to send data'), group('pay', 'Payments'));
  pick(ways.find((w) => w.id === 'got-it')); score(d.score); wall(); setInterval(wall, 10000);
}).catch(() => sorry({}));
