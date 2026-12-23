/**
 * THE ADVISER. Sorts harmless traffic so a person is only asked about things that matter.
 *
 * It comes second, never first. mayAdvise() is a fixed rule and runs before any model: anything carrying money,
 * identity, contact or agreement fields, a card number, contents that cannot be read, a form or page move, a change or
 * delete, or no page to look at goes straight to a person and the adviser never hears of it. What is left can be
 * waved through only on a confident "background"; every other answer, and every failure, goes to a person.
 *
 * Off unless switched on, because it sends the site's address, the page's words and the field names to an outside
 * service. Never the values.
 */
import { words, plainUrl, maskNumbers, SERIOUS, sha } from './facts.js';

export const DEFAULT_MODEL = '~typesafe/jev-latest';
const SORTABLE = new Set(['xhr', 'fetch', 'xmlhttprequest', 'beacon', 'ping']);

/** null when the adviser may look, otherwise why a person must. */
export function mayAdvise(r) {
  if (r.method !== 'POST') return 'changes-or-deletes';
  if (r.isNavigation || !SORTABLE.has(r.resourceType)) return 'form-or-page-move';
  if (r.card) return 'card-number';
  if (r.unreadable) return 'cannot-read-contents';
  if (!r.words) return 'no-page-to-look-at';
  if ((r.fields ?? []).some((f) => SERIOUS.test(f))) return 'serious-fields';
  if (/(^|[/_.-])(pay|charge|checkout|order|purchase|buy|donate|transfer|delete|remove|cancel|confirm|subscribe|unsubscribe|book|sign-?up|register|send|message)/i.test(words(new URL(r.url).pathname))) return 'serious-address';
  return null;
}

export function createAdviser({ apiKey, model = DEFAULT_MODEL, endpoint = 'https://openrouter.ai/api/alpha/decisions', minConfidence = 0.7, maxCalls = 200, timeoutMs = 5000, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const known = new Map(); let calls = 0;
  async function sort(r) {
    const rule = mayAdvise(r);
    if (rule) return { background: false, why: rule };
    const state = [`Request: POST ${plainUrl(r.url)}`, `Body: ${r.fingerprint?.bytes ?? 0} bytes`, `Page title: ${maskNumbers(r.title).slice(0, 120)}`, `Words on screen: ${maskNumbers(r.words).slice(0, 600)}`, `Fields being sent: ${r.fields.join(', ') || 'none'}`].join('\n');
    const memo = sha(state);
    if (known.has(memo)) return { ...known.get(memo), remembered: true };
    if (calls >= maxCalls) return { background: false, why: 'adviser-limit-reached' };
    calls += 1;
    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST', signal: AbortSignal.timeout(timeoutMs), headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, state, questions: { action: { type: 'choice', instructions: 'Pick the careful option when unsure', question: "Does this web request act on the user's behalf, or is it background traffic?", criteria: { ask_person: 'buys, sends, submits, signs up, deletes, reserves, posts or changes something', background: 'analytics, error reporting, adverts, page loading or a plain search' } } } }),
      });
      if (!res.ok) return { background: false, why: `adviser-error-${res.status}` };
      const reply = await res.json(); const a = reply?.answers?.action; const confidence = Number(a?.confidence);
      const out = { background: a?.choice === 'background' && confidence >= minConfidence, why: `adviser-says-${a?.choice === 'background' ? 'background' : 'ask'}`, confidence: Number.isFinite(confidence) ? confidence : null, model: reply?.model ?? null };
      if (known.size > 500) known.clear();
      known.set(memo, out); return out;
    } catch (err) {
      log('warn', 'adviser did not answer, asking a person', { error: err?.name });
      return { background: false, why: 'adviser-did-not-answer' };
    }
  }
  return { sort, stats: () => ({ calls, maxCalls, model, minConfidence }) };
}
