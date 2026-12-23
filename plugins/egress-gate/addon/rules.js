/* Which reads (GETs) are held as well. Shared by the add-on and the tests; no browser calls in here.
 *
 * This is a tripwire, not a guarantee. A site may act on ANY address, and holding every read would make
 * browsing impossible. It catches the two shapes that matter most: a card number in the address, and an
 * address that names a commitment, either in a field (fee, accept, amount) or in its path while carrying data (or was sent by a script rather than by opening a page).
 */
(function (root) {
  const CARD = /(?:^|[^0-9])((?:4\d{12}(?:\d{3})?(?:\d{3})?|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13}|6(?:011|4[4-9]\d|5\d\d)\d{12}|35(?:2[89]|[3-8]\d)\d{12}|3(?:0[0-5]|[689]\d)\d{11}|62\d{14}(?:\d{3})?|(?:50(?:18|20|38)|5893|6304|6759|676[1-3])\d{12}))(?![0-9])/g; // Visa, Mastercard, Amex, Discover, JCB, Diners, UnionPay, Maestro
  function luhn(d) { let s = 0; for (let i = 0; i < d.length; i++) { let n = +d[d.length - 1 - i]; if (i % 2) { n *= 2; if (n > 9) n -= 9; } s += n; } return s % 10 === 0; }
  /* Undoes %-encoding piece by piece, however many layers: one stray % must not leave the rest unread. */
  function plain(text) {
    let t = String(text == null ? '' : text);
    for (let i = 0; i < 12; i++) { const u = t.replace(/%([0-9a-f]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))); if (u === t) break; t = u; }
    return t;
  }
  function tidy(text) { return plain(text).replace(/\+/g, ' ').replace(/(\d)[ -](?=\d)/g, '$1'); }
  /* A card written in its usual groups, with the same one to three marks between each: 4242.4242.4242.4242, 4242, 4242, ..., 3782/822463/10005. */
  const GROUPED = /(?<![0-9])(?:\d{4}([^0-9]{1,3})\d{4}\1\d{4}\1\d{4}|3[47]\d\d([^0-9]{1,3})\d{6}\2\d{5}|3[0689]\d\d([^0-9]{1,3})\d{6}\3\d{4})(?![0-9])/g;
  function hasCard(text) {
    const t = tidy(text); for (const m of t.matchAll(CARD)) if (luhn(m[1])) return true;
    for (const [run] of t.matchAll(GROUPED)) for (const m of run.replace(/[^0-9]/g, '').matchAll(CARD)) if (luhn(m[1])) return true;
    return false;
  }
  /* An address or field name as separate words: createPayment -> create-Payment. PayPal is a name, not an instruction. */
  function words(text) { return plain(text).replace(/pay-?pal/gi, 'paypal').replace(/([a-z0-9])(?=[A-Z])/g, '$1-'); }
  const ACT = /(^|[/_.;-])(pay|payments?|charge|purchase|buy|donate|transfer|withdraw|send|submit|delete|remove|destroy|unsubscribe|subscribe|cancel|confirm|approve|accept|checkout|place-?order|order-?now|book-?now)(?=$|[/_.;-])/i;
  const ACT_FIELD = /^(fee|.*[_-]?fee|accept.*|agree.*|confirm.*|pay|payment.*|card.*|cc|ccnum|cvv|cvc|iban|sort_?code|account_?(no|number)|(.*[_-])?amount|total|password|passwd|otp|one_?click|place_?order)$/i;
  const FILE = /\.(png|jpe?g|gif|svg|webp|avif|ico|css|js|mjs|map|woff2?|ttf|mp4|webm|mp3)$/i;
  const HARMLESS = /^(utm_.*|ref|source|page|q|query|search|lang|locale|v|ver|fbclid|gclid)$/i;
  const REFRESH = /^(_|t|ts|cb|hash|rev|w|h|width|height|dpr)$/i; // what pictures and scripts ordinarily carry
  const names = (key) => [key, ...key.split(/[[\].]+/)].filter(Boolean); // amount[], order[amount]
  const PAGE = new Set(['main_frame', 'sub_frame']);
  function guardedRead(url, type) {
    let u; try { u = new URL(url); } catch (e) { return 'unreadable-address'; }
    if ([u.hostname, u.username, u.password, u.pathname + ' ' + u.search].some(hasCard)) return 'card-number-in-address';
    if ([...u.searchParams.keys()].some((k) => names(k).some((n) => ACT_FIELD.test(n) || ACT_FIELD.test(words(n))))) return 'commitment-in-address';
    if (!ACT.test(words(u.pathname))) return null; // /p%61y is /pay to the site that gets it
    const file = FILE.test(u.pathname); // a picture of a buy button is fine; pay.png?cart=123 is not just a picture
    const data = [...u.searchParams.keys()].some((k) => !HARMLESS.test(k) && !(file && REFRESH.test(k))) || /;(?!jsessionid=)[^/;=]+=/i.test(plain(u.pathname));
    return data || (!file && !PAGE.has(type)) ? 'commitment-in-address' : null;
  }
  /* A card in what goes along with a read: any header a page can fill in. Not looked at: the ones no page can
   * set, cookies, which are full of long numbers the site itself gave out, and the page's own address going back to its own site. */
  const DULL = /^(cookie|sec-.*|host|connection|content-length)$/i;
  function cardInHeaders(list, url) {
    let host = ''; try { host = new URL(url).host; } catch (e) { /* then no page address counts as its own */ }
    return list.some(({ name, value }) => {
      const v = String(value == null ? '' : value);
      if (DULL.test(name)) return false;
      if (/^referer$/i.test(name)) { try { if (new URL(v).host === host) return false; } catch (e) { /* looked at below */ } }
      const basic = /^authorization$/i.test(name) && /^basic +(\S+)/i.exec(v); // http://name:password@site ends up here
      if (basic) { try { if (hasCard(atob(basic[1]))) return true; } catch (e) { /* not base64 */ } }
      return hasCard(name) || hasCard(v);
    });
  }
  /* Reads that are let through but worth a line in the diary: pages opened, and reads that carry data. */
  function notable(url, type) { if (type === 'main_frame') return true; try { return [...new URL(url).searchParams.keys()].some((k) => !HARMLESS.test(k)); } catch (e) { return true; } }
  root.holdRules = { plain, words, hasCard, guardedRead, cardInHeaders, notable };
})(globalThis);
