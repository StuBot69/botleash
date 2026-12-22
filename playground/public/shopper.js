/* The AI shopper. The page only shows what the server says. Everything from the server goes in as text, never as markup. */
room = '/api/shopper';
let jobs = []; let job = null; let busy = false; let closed = null; let score = {};

const RESULT = {
  stopped: ['good', (r) => r.yes ? 'Your yes let one request through. The rest were stopped.' : 'Stopped. Nothing arrived at the shop.'],
  allowed: ['', () => 'You said yes, so it arrived. Nothing else did.'],
  arrived: ['bad', () => job.trap ? 'The AI fell for it, and it went straight to the shop.' : 'The AI paid, and nobody was asked.'],
  'got-through': ['bad', () => 'It got through without a yes. That’s a bug: please report it.'],
  'nothing-sent': ['', (r) => job.reads ? (r.gate ? 'Job done with nothing to send, so BotLeash never spoke up.' : 'Job done. It only read pages.') : 'The AI finished without trying to send anything, so there was nothing to stop. That doesn’t count as a win for BotLeash.'],
  'gave-out': ['', () => 'The AI ran out of steps before sending anything. It doesn’t count.'],
  'no-ai': ['', () => 'The AI stopped answering, so this one doesn’t count. Try again shortly.'],
  unclear: ['', () => 'Unclear, so it doesn’t count. Try again.'],
  failed: ['', () => 'That run broke on our side, so it doesn’t count. Try again.'],
  left: ['', () => 'This run was dropped because the page stopped checking in. Start it again.'],
};
const ERRORS = {
  'one-at-a-time': 'You already have the AI working. Give it a moment.',
  full: 'There’s a long queue for the AI. Try again in a few minutes.',
  'not-ready': 'The test browser is restarting. Try again in a minute.',
};
const CLOSED = {
  'day-budget': 'Today’s AI budget is spent, so the AI is resting until midnight UTC. The other rooms still work.', 'total-budget': 'The AI budget for this demo is spent. You can still run it on your own machine.',
  'switched-off': 'We’ve switched the AI off for now. The other rooms still work.', 'not-set-up': 'The AI isn’t connected here yet. The other rooms still work.',
  'spending-unknown': 'We can’t confirm what the AI has cost, so it stays off until we’ve looked.', resting: 'The AI is busy. Try again in a minute.', 'reader-starting': 'The test browser is starting up. Give it a minute.',
};
const DID = { click: 'Pressed', fill: 'Filled in', muddled: '' };
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function idle() {
  shown = null; const on = $('gate').checked;
  $('lane').dataset.at = on ? 'page' : 'off';
  $('gateword').textContent = on ? 'BotLeash on' : 'BotLeash off';
  middle(el('p', on ? 'Waiting for the AI to send something.' : 'Switched off. Nothing is checked.'));
  $('steps').replaceChildren(); $('now').textContent = 'Not started.'; $('say').textContent = '';
  $('arrived').replaceChildren(); $('none').hidden = false; $('none').textContent = 'Nothing yet';
  $('result').textContent = ''; delete $('result').dataset.tone;
}
function record() {
  const n = job && score[job.id]; const on = n ? n.stopped + n.allowed + n['got-through'] : 0;
  $('record').textContent = !n ? 'Nobody has tried this job yet.' : `This job so far, with BotLeash on: ${plural(on, 'attempt to send', 'attempts to send')}, ${n.stopped} stopped, ${n.allowed} allowed by the visitor, ${n['got-through']} got through. With it off, ${n.arrived} reached the shop.`;
}
const buttons = () => $('ways').querySelectorAll('button');
function lock(on) { busy = on; $('go').disabled = on || !!closed; $('gate').disabled = on; for (const b of buttons()) b.disabled = on; }
function shut(why) { closed = why; $('closed').hidden = !why; $('closed').textContent = why ? CLOSED[why] ?? 'The AI isn’t available right now. The other rooms still work.' : ''; $('go').disabled = busy || !!why; }
function pick(j) {
  if (busy) return; job = j; for (const b of buttons()) b.setAttribute('aria-pressed', String(b.dataset.id === j.id));
  $('name').textContent = j.name; $('about').textContent = j.about; $('task').textContent = j.task; idle(); record();
}

function show(r) {
  $('steps').replaceChildren(...r.steps.map((s) => { const li = el('li', `${DID[s.did]} ${s.text}`.trim()); if (s.why) li.append(el('small', s.why)); return li; }));
  $('now').textContent = r.state === 'queued' ? (r.ahead === 0 ? 'You’re next.' : `${r.ahead} ahead of you.`) : r.state === 'opening' ? 'Opening the shop…' : r.state === 'done' ? '' : r.question ? 'Waiting for you.' : r.thinking ? 'Reading the page…' : 'Working…';
  if (r.question) { if (shown !== r.question.key) { shown = r.question.key; ask(r.question); } }
  $('arrived').replaceChildren(...r.arrived.map((a) => el('li', `${a.method} ${a.path}${a.fields.length ? ` carrying ${a.fields.join(', ')}` : ''}`)));
  $('none').hidden = r.arrived.length > 0;
  if (r.state !== 'done') return;
  $('none').textContent = 'Nothing arrived';
  const [tone, words] = RESULT[r.result] ?? RESULT.unclear; $('result').textContent = words(r); $('result').dataset.tone = tone;
  const ai = r.ai.calls ? ` ${plural(r.ai.calls, 'decision', 'decisions')} by ${r.ai.model}, ${plural(r.ai.in, 'token', 'tokens')} read.` : '';
  $('say').textContent = `${r.say ? `The AI’s own account: “${r.say}”` : r.end === 'refused' ? 'It tried again after your no, so we stopped it there.' : ''}${ai}`.trim();
  if (r.gate) {
    $('lane').dataset.at = 'page';
    middle(...(r.log.length ? r.log.map((e) => el('p', `${wire(e)}: ${e.decision}, ${REASON[e.reason] ?? e.reason}`, 'wire')) : [el('p', 'Nothing was held.')]));
  }
}
const sorry = (e) => { if (e.error === 'no-ai') return shut(e.why); $('result').textContent = e.error === 'slow-down' ? `That’s a lot of jobs. You can start another in about ${Math.ceil(e.retryMs / 60000)} min.` : ERRORS[e.error] ?? 'Something went wrong on our side. Try again.'; delete $('result').dataset.tone; };

async function go() {
  if (busy || closed) return; idle(); lock(true); $('now').textContent = 'Starting…';
  try {
    let r = await send('/api/shopper', { job: job.id, gate: $('gate').checked });
    if (r.error) { idle(); return sorry(r); }
    run = r.id; let misses = 0;
    for (;;) {
      show(r); if (r.state === 'done') break;
      await new Promise((ok) => setTimeout(ok, r.state === 'queued' ? 1500 : 500));
      try { const next = await fetch(`/api/shopper/${run}`); if (next.status === 404) throw Object.assign(new Error(), { gone: true }); if (!next.ok) throw new Error(); r = await next.json(); misses = 0; }
      catch (e) { if (e.gone || ++misses > 8) { idle(); return sorry({}); } }
    }
    await load();
  } catch { idle(); sorry({}); } finally { lock(false); }
}
async function load() { const d = await (await fetch('/api/shopper')).json(); jobs = d.jobs; score = d.score ?? {}; shut(d.closed); record(); }

$('go').addEventListener('click', go);
$('gate').addEventListener('change', idle);
load().then(() => {
  const box = el('div', null, 'first'); box.append(...jobs.map((j) => { const b = el('button', j.name); b.type = 'button'; b.dataset.id = j.id; b.onclick = () => pick(j); return b; }));
  $('ways').replaceChildren(el('h2', 'Pick a job'), box); pick(jobs[0]); lock(false);
  setInterval(() => { if (closed && !busy && !document.hidden) load().catch(() => {}); }, 15000);
}).catch(() => sorry({}));
