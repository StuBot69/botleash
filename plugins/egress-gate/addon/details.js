/* Does this address carry one of the person's own details? Shared by the add-on and the gate; no browser calls here.
 *
 * `list` is made by ../lib/details.js: [{ kind, res: [regex text], words: [[regex text, ...]], hashes: [hex] }].
 * It looks at the whole address after undoing %-encoding (however many layers), and inside anything that reads as
 * base64 or hex, two layers deep. It is a net, not a wall: details split up, scrambled, compressed or encrypted get by. */
(function (root) {
  const MARKS = /[\u0300-\u036f\u00ad\u200b-\u200f\u2060\ufeff]/g;
  const clean = (s) => (/^[\x00-\x7f]*$/.test(s) ? s : s.normalize('NFKD').replace(MARKS, '')).toLowerCase();
  const decoder = new TextDecoder();
  const utf8 = (bytes) => decoder.decode(bytes);
  const TEXT = /^(?:[\x00-\x7f]|[\xc2-\xdf][\x80-\xbf]|[\xe0-\xef][\x80-\xbf]{2}|[\xf0-\xf4][\x80-\xbf]{3})*$/;
  /** Unwrapped bytes as text. Most are rubbish: then only the plain letters among them can match, and the costly part is skipped. */
  const words = (raw) => (TEXT.test(raw) ? clean(/[\x80-\xff]/.test(raw) ? utf8(Uint8Array.from(raw, (c) => c.charCodeAt(0))) : raw) : raw.toLowerCase());
  const unescape1 = (s) => s
    .replace(/(?:%[0-9a-f]{2})+/gi, (m) => utf8(Uint8Array.from(m.slice(1).split('%'), (h) => parseInt(h, 16))))
    .replace(/\\u([0-9a-f]{4})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
  /** Undo every layer. Each pass shortens the text; more than 12 layers is nobody's honest address. */
  function peel(s) { for (let i = 0; i < 12; i++) { const t = unescape1(s); if (t === s) return s; s = t; } return null; }
  function base64(run) {
    let b = run.replace(/-/g, '+').replace(/_/g, '/'); if (b.length % 4 === 1) b = b.slice(0, -1);
    try { return atob(b); } catch (e) { return ''; }
  }
  const compiled = new WeakMap();
  function ready(list) {
    if (!compiled.has(list)) compiled.set(list, list.map((d) => ({ kind: d.kind, res: d.res.map((r) => new RegExp(r)), words: d.words.map((w) => w.map((r) => new RegExp(r))), hashes: d.hashes })));
    return compiled.get(list);
  }
  function test(t, list, found) {
    for (const d of list) if (!found.has(d.kind) && (d.res.some((r) => r.test(t)) || d.words.some((w) => w.every((r) => r.test(t))) || d.hashes.some((h) => t.includes(h)))) found.add(d.kind);
  }
  function look(text, list, found, depth) {
    const t = peel(text);
    if (t === null) { found.add('something wrapped too deeply to check'); return; }
    test(clean(t), list, found);
    if (depth === 0) return;
    // Unwrapped text that is itself readable may be wrapped again, so it gets the full look; rubbish gets a quick one.
    const inner = (raw) => { if (raw.length < 5) return; test(words(raw), list, found); if (depth > 1 && !/[^\t\n\r\x20-\x7e]/.test(raw)) look(raw, list, found, depth - 1); };
    for (const [run] of t.matchAll(/[A-Za-z0-9+/_-]{8,}/g)) {
      const parts = new Set([run, ...run.split('/'), ...run.split(/[-_]/)]);
      for (const p of parts) if (p.length >= 8) for (let i = 0; i < 4; i++) inner(base64(p.slice(i)));
    }
    for (const [run] of t.matchAll(/(?:[0-9a-f]{2}){6,}/gi)) inner(run.replace(/../g, (h) => String.fromCharCode(parseInt(h, 16))));
  }
  /** The kinds of detail found, e.g. ['email address']. */
  function find(text, list) {
    if (!list || !list.length) return [];
    const found = new Set(); look(String(text), ready(list), found, 2); return [...found];
  }
  root.holdDetails = { find, clean };
})(globalThis);
