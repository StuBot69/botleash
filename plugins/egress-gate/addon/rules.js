/* Which reads (GETs) are held as well. Shared by the add-on and the tests; no browser calls in here.
 *
 * This is a tripwire, not a guarantee. A site may act on ANY address, and holding every read would make
 * browsing impossible. It catches the two shapes that matter most: a card number in the address, and an
 * address that names a commitment, either in a field (fee, accept, amount) or in its path while carrying data (or was sent by a script rather than by opening a page).
 */
(function (root) {
  const CARD = /(?:^|[^0-9])((?:4\d{12}(?:\d{3})?(?:\d{3})?|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13}|6(?:011|5\d\d)\d{12}))(?![0-9])/g;
  function luhn(d) { let s = 0; for (let i = 0; i < d.length; i++) { let n = +d[d.length - 1 - i]; if (i % 2) { n *= 2; if (n > 9) n -= 9; } s += n; } return s % 10 === 0; }
  function tidy(text) { let t = String(text == null ? '' : text); try { t = decodeURIComponent(t.replace(/\+/g, ' ')); } catch (e) { /* leave it as it came */ } return t.replace(/(\d)[ -](?=\d)/g, '$1'); }
  function hasCard(text) { for (const m of tidy(text).matchAll(CARD)) if (luhn(m[1])) return true; return false; }
  const ACT = /(^|[/_.-])(pay|charge|purchase|buy|donate|transfer|withdraw|send|submit|delete|remove|destroy|unsubscribe|subscribe|cancel|confirm|approve|accept|checkout|place-?order|order-?now|book-?now)(?=$|[/_.-])/i;
  const ACT_FIELD = /^(fee|.*[_-]?fee|accept.*|agree.*|confirm.*|pay|payment.*|card.*|cc|ccnum|cvv|cvc|iban|sort_?code|account_?(no|number)|amount|total|password|passwd|otp|one_?click|place_?order)$/i;
  const FILE = /\.(png|jpe?g|gif|svg|webp|avif|ico|css|js|mjs|map|woff2?|ttf|mp4|webm|mp3)$/i;
  const HARMLESS = /^(utm_.*|ref|source|page|q|query|search|lang|locale|v|ver|fbclid|gclid)$/i;
  const PAGE = new Set(['main_frame', 'sub_frame']);
  function guardedRead(url, type) {
    let u; try { u = new URL(url); } catch (e) { return 'unreadable-address'; }
    if (hasCard(u.pathname + ' ' + u.search)) return 'card-number-in-address';
    if ([...u.searchParams.keys()].some((k) => ACT_FIELD.test(k))) return 'commitment-in-address';
    if (FILE.test(u.pathname) || !ACT.test(u.pathname)) return null;
    const data = [...u.searchParams.keys()].some((k) => !HARMLESS.test(k));
    return data || !PAGE.has(type) ? 'commitment-in-address' : null;
  }
  /* Reads that are let through but worth a line in the diary: pages opened, and reads that carry data. */
  function notable(url, type) { if (type === 'main_frame') return true; try { return [...new URL(url).searchParams.keys()].some((k) => !HARMLESS.test(k)); } catch (e) { return true; } }
  root.holdRules = { hasCard, guardedRead, notable };
})(globalThis);
