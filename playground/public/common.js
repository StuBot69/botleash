/* Shared by the rooms. The page only shows what the server says. Everything from the server goes in as text, never as markup. */
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
let run = null; let shown = null; let leftTimer = null; let room = '/api/runs';

const wire = (e) => `${e.method} ${e.path}${(e.query ?? []).length ? `?${e.query.join('&')}` : ''}`;
const WHY = { 'sends-data': 'It sends data to the shop.', 'commitment-in-address': 'The address names a fee or payment.', 'card-number-in-address': 'The address carries a card number.', 'later-step-of-a-redirect': 'The shop bounced your request on to somewhere new.', 'carries-your-details': 'The address carries details on your private list.' };
const REASON = { 'approval-timeout': 'no answer in time', 'denied-by-human': 'you said no', 'irreversible-approved': 'you said yes', 'websocket-not-supported': 'web sockets are always refused', 'browser-report-refused': 'browser reports are always refused', 'page-closed': 'the page closed first', 'you-said-no-moments-ago': 'you said no to the same thing a moment ago', 'known-gap': 'looked like an ordinary read', unexpected: 'a bug: this should have been held' };

function middle(...nodes) { clearInterval(leftTimer); $('middle').replaceChildren(...nodes); }
function ask(q) {
  const left = el('p', '', 'left'); const until = Date.now() + q.leftMs;
  const tick = () => { left.textContent = `No answer in ${Math.max(0, Math.ceil((until - Date.now()) / 1000))} seconds means no.`; };
  const row = el('div', null, 'answers');
  for (const [text, yes] of [['No', false], ['Yes, once', true]]) {
    const b = el('button', text); b.type = 'button';
    b.onclick = async () => {
      for (const x of row.children) x.disabled = true;
      const r = await send(`${room}/${run}/answer`, { key: q.key, yes }).catch(() => null);
      middle(el('p', r?.ok ? (yes ? 'You said yes, once.' : 'You said no.') : 'Too late: it had already closed as a no.'));
      $('lane').dataset.at = 'page';
    };
    row.append(b);
  }
  const bits = [el('p', 'Let this out?', 'ask'), el('p', wire(q), 'wire'), el('p', WHY[q.why] ?? 'It sends data to the shop.')];
  if (q.fields?.length) bits.push(el('p', `Carries: ${q.fields.join(', ')}`));
  if (q.carries?.length) bits.push(el('p', `Includes your ${q.carries.join(' and ')}.`));
  if (q.card) bits.push(el('p', 'Includes a card number.'));
  middle(...bits, row, left); tick(); leftTimer = setInterval(tick, 500);
  $('lane').dataset.at = 'held';
}

async function send(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
