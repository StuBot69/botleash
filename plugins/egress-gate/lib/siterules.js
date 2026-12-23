/**
 * Rules the person writes, site by site. A rule can only add a refusal or a question. It never lets anything through:
 * a site on `approvedSites` skips the new-site question and nothing else.
 *
 * Anything here that can't be understood throws, and the gate then refuses every session. A misspelt rule that was
 * quietly skipped would be a rule the person believes in and doesn't have.
 */
import { words } from './facts.js';

const KNOWN = ['neverPay', 'askNewSites', 'approvedSites'];
export const RULE_REASONS = Object.freeze({ NEVER_PAY: 'your-rule-never-pay-here', NEW_SITE: 'new-site' });
const bare = (host) => host.replace(/\.$/, '').replace(/^www\./, '');
export const siteOf = (url) => { try { return bare(new URL(url).hostname); } catch { return null; } };

function site(text, where) {
  const no = (why) => { throw new Error(`"${String(text).slice(0, 80)}" in ${where} ${why}`); };
  if (typeof text !== 'string' || !text.trim()) no('should be a site, like "shop.example"');
  const t = text.trim().replace(/^\*\./, ''); let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `http://${t}`); } catch { no('is not a site'); }
  if (u.pathname !== '/' || u.search || u.hash) no('names a page; rules are for whole sites, so use just the site');
  const host = bare(u.hostname);
  if (!/^[a-z0-9.:[\]-]+$/.test(host) || (!host.includes('.') && !host.includes(':') && host !== 'localhost')) no('is not a site');
  return host;
}

/** Fields and addresses that mean money is moving. Narrower than facts.SERIOUS, because a match is refused, not asked about. */
const MONEY_FIELD = /card.?(num|no\b)|^card$|cvv|cvc|iban|sort.?code|account.?n(o\b|um)|payment|^pay|amount|total|fee(s?$|[A-Z_-])|donat|one.?click|debit|purchase|trial/i;
const MONEY_PATH = /(^|[/_.;-])(pay|payment|payments|charge|purchase|buy|donate|checkout|place-?order|order-?now|book-?now)(?=$|[/_.;-])/i;
const MONEY_TOKEN = /["'=:](tok|pm|src|card|pi|seti)_[a-z0-9]/i; // a card already swapped for a code

export function parseRules(raw) {
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('"rules" should look like {"neverPay": ["shop.example"], "askNewSites": true}');
  const odd = Object.keys(raw).filter((k) => !KNOWN.includes(k));
  if (odd.length) throw new Error(`"rules" has something it doesn't know: ${odd.map((k) => `"${k.slice(0, 40)}"`).join(', ')}. Use only ${KNOWN.join(', ')}`);
  const sites = (k) => { const v = raw[k] ?? []; if (!Array.isArray(v)) throw new Error(`"${k}" should be a list of sites, like ["shop.example"]`); return v.map((s) => site(s, `"${k}"`)); };
  if (raw.askNewSites !== undefined && typeof raw.askNewSites !== 'boolean') throw new Error('"askNewSites" should be true or false, without quotes');
  const neverPay = sites('neverPay'); const approvedSites = sites('approvedSites');
  const on = (list, host) => host !== null && list.some((s) => host === s || host.endsWith(`.${s}`));
  return {
    askNewSites: raw.askNewSites === true, neverPay, approvedSites, any: raw.askNewSites === true || neverPay.length > 0,
    approved: (url) => on(approvedSites, siteOf(url)),
    /** The request goes to such a site, comes from a page on one, or was bounced on by one. */
    neverPayHere: (...urls) => neverPay.length > 0 && urls.some((u) => u && on(neverPay, siteOf(u))),
    looksLikePayment: ({ card, why, fields, url, text }) => {
      if (card || /^card-number/.test(why ?? '')) return true;
      let where = ''; try { where = words(new URL(url).pathname); } catch { /* judged on the rest */ }
      return (fields ?? []).some((f) => MONEY_FIELD.test(f.split('.').at(-1))) || MONEY_PATH.test(where) || MONEY_TOKEN.test(text ?? '');
    },
  };
}
