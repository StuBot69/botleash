/**
 * What a held request is carrying, in words a person (or the adviser) can judge.
 * Field NAMES only. Values never leave this file.
 */
import { createHash } from 'node:crypto';
import '../addon/rules.js';

export const { plain, words, hasCard, guardedRead, cardInHeaders } = globalThis.holdRules;

/** Field names that mean money, identity or agreement. These always go to a person, whatever the adviser thinks. */
export const SERIOUS = /card|cvv|cvc|iban|sort.?code|account|bank|pay|token|price|amount|total|terms|accept|agree|consent|trial|plan|order|basket|cart|book|seat|fee|purchase|buy|donat|subscri|password|passwd|otp|email|phone|address|message|comment|delete|remove|cancel|confirm/i;

const CARD_LIKE = /\d(?:[ -]?\d){11,18}/g;
export const maskNumbers = (text) => String(text ?? '').replace(CARD_LIKE, '[number hidden]');

/** Address with the values taken out: enough to see where it went, nothing to steal. */
export function plainUrl(url) {
  try {
    const u = new URL(url);
    const names = [...new Set([...u.searchParams.keys()])];
    // A card can be written with dots, or in code, where maskNumbers would not know it.
    const site = hasCard(u.hostname) ? `${u.protocol}//[number hidden]` : u.origin;
    const parts = u.pathname.split('/').map((p) => (hasCard(p) ? '[number hidden]' : p)).join('/');
    return maskNumbers(site + (hasCard(parts) ? '/[number hidden]' : parts)) + (names.length ? `?${names.map((n) => (hasCard(n) ? '[number hidden]' : maskNumbers(n))).join('&')}` : '');
  } catch {
    return '[unreadable address]';
  }
}

function names(value, prefix = '', out = new Set(), depth = 0) {
  if (value && typeof value === 'object' && depth < 5) {
    for (const [k, v] of Object.entries(value)) {
      const name = Array.isArray(value) ? prefix : prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object') names(v, name, out, depth + 1);
      else out.add(name);
    }
  }
  return out;
}

/** { fields, readable, card } for a text or form body. readable:false means "could not tell", never "empty". */
export function describeBody({ text = null, form = null, query = '' } = {}) {
  let found = new Set(); let readable = true;
  if (form) found = new Set(Object.keys(form));
  else if (text) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') found = names(parsed); else readable = false;
    } catch {
      if (/^[^=&\s]{1,80}=[^&]*(&[^=&\s]{1,80}=[^&]*)*$/.test(text.trim())) found = new Set(new URLSearchParams(text).keys());
      else readable = false;
    }
  }
  for (const k of new URLSearchParams(query).keys()) found.add(k);
  const card = hasCard(form ? Object.values(form).flat().join(' , ') : text ?? '') || hasCard(query);
  return { fields: [...found].slice(0, 40).map((f) => maskNumbers(f).slice(0, 60)), readable, card };
}

export const sha = (data) => createHash('sha256').update(data).digest('hex');
/** One key for a form however it was encoded, so both layers can tell they are looking at the same form. */
export const formKey = (form) => `form:${sha(JSON.stringify(Object.entries(form).map(([k, v]) => [k, [].concat(v).map(String)]).sort()))}`;

/** Every key the browser-wide layer might compute for the request Playwright shows us. */
export async function bodyKeys(request) {
  let buf = null;
  try { buf = request.postDataBuffer?.() ?? null; } catch { buf = null; }
  if (!buf || !buf.length) return ['none'];
  const keys = [`raw:${sha(buf)}`];
  try {
    const type = request.headers?.()['content-type'] ?? '';
    if (/form/i.test(type)) {
      const form = {};
      for (const [k, v] of await new Response(buf, { headers: { 'content-type': type } }).formData()) (form[k] ??= []).push(typeof v === 'string' ? v : v.name);
      keys.push(formKey(form));
    }
  } catch { /* not comparable: the other layer simply asks again */ }
  return keys;
}
