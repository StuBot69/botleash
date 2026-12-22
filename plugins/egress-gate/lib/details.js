/**
 * The person's own details: read once from a private file, turned into patterns, and never written anywhere else.
 *
 * Nothing in here puts a detail in an error message. JSON.parse quotes the text it choked on, so its message is
 * never passed on either.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../addon/details.js';

const { find, clean } = globalThis.holdDetails;
export const KINDS = Object.freeze({ email: 'email address', phone: 'phone number', postcode: 'postcode', address: 'home address', name: 'name' });
const GAP = '[^a-z0-9]{0,3}';
const FIELD = '&[^=&]{1,30}='; // the next part sits in the next field: number=1&street=Example+Street
const SHORT = { street: 'st', road: 'rd', avenue: 'ave?', lane: 'ln', drive: 'dr', court: 'ct', place: 'pl', terrace: 'terr?', crescent: 'cres', gardens: 'gdns', square: 'sq', close: 'cl' };
const tokens = (s) => clean(s).match(/[a-z0-9]+/g) ?? [];
const whole = (s) => `(?<![a-z0-9])${s}(?![a-z0-9])`;
const bad = (kind, i, why) => { throw new Error(`"${kind}" entry ${i + 1} ${why}`); };

const MAKE = {
  email(text, i) {
    const at = text.lastIndexOf('@'); const user = tokens(text.slice(0, at).split('+')[0]); const site = tokens(text.slice(at + 1));
    if (at < 1 || !user.length || site.length < 2) bad('email', i, 'is not an email address');
    const u = user.join(GAP); const long = [...user, ...site].join('').length >= 12;
    const dotted = site.join(`${GAP}(?:dot)?${GAP}`);
    const res = [`${u}(?:[+ ][a-z0-9._-]{1,40})?(?:[^a-z0-9]{1,3}|${GAP}at${GAP}|${FIELD})${dotted}`].map((r) => (long ? r : whole(r)));
    if (long) res.push([...user, ...site].join(''));
    return { res, words: [], hashes: hashes([text.trim().toLowerCase()]) };
  },
  phone(text, i) {
    const d = text.replace(/\D/g, ''); if (d.length < 7) bad('phone', i, 'is too short to look for (7 digits or more)');
    const tail = d.slice(-9); const home = d.replace(/^00/, '').replace(/^(?:44)?0?/, '');
    return { res: [`(?<![0-9])(?:[0-9][^0-9a-z]{0,3}){0,6}${[...tail].join('[^0-9a-z]{0,3}')}(?![0-9])`], words: [], hashes: hashes([d, `+${d}`, home, `0${home}`, `44${home}`, `+44${home}`]) };
  },
  postcode(text, i) {
    const p = tokens(text).join(''); if (p.length < 5) bad('postcode', i, 'is too short to look for (5 characters or more)');
    const uk = /^([a-z]{1,2}\d[a-z\d]?)(\d[a-z]{2})$/.exec(p);
    return { res: [whole(uk ? `${uk[1]}${GAP}${uk[2]}` : [...p].join('[^a-z0-9]?'))], words: [], hashes: [] };
  },
  address(text, i) {
    const lines = text.split(/[,\n;]/).map(tokens).filter((t) => t.length);
    let t = null;
    for (const line of lines) { const n = line.findLastIndex((w, k) => /\d/.test(w) && line.slice(k + 1).some((x) => /^[a-z]{3,}$/.test(x))); if (n >= 0) { t = line.slice(n); break; } }
    t ??= lines.slice(0, 2).flat(); // a house with a name instead of a number
    if (t.length < 2 || t.join('').length < 6) bad('address', i, 'needs a house number or name and a street');
    const say = t.map((w) => (SHORT[w] ? `(?:${w}|${SHORT[w]})` : w));
    return { res: [whole(`${say[0]}(?:${GAP}|${FIELD})${say.slice(1).join(GAP)}`)], words: [], hashes: [] };
  },
  name(text, i) {
    const t = tokens(text).filter((w) => w.length > 1); const ends = [...new Set([t[0], t.at(-1)])];
    if (!t.length || (ends.length < 2 && t[0].length < 5)) bad('name', i, 'needs a first and last name; one short name would match far too much');
    const word = (w) => `(?<![a-z])${w}(?![a-z])`;
    return { res: ends.length > 1 && ends.join('').length >= 8 ? [ends.join(''), [...ends].reverse().join('')] : [], words: [ends.map(word)], hashes: [] };
  },
};
/** Trackers often send an email or phone number as a fingerprint instead. The common ones are easy to know in advance. */
function hashes(forms) { return [...new Set(forms)].flatMap((f) => ['md5', 'sha1', 'sha256'].map((h) => createHash(h).update(f).digest('hex'))); }

export function compileDetails(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('it should be a list of your details, like {"email": ["..."]}');
  const strange = Object.keys(data).filter((k) => !Object.hasOwn(KINDS, k)).length;
  if (strange) throw new Error(`it has ${strange} heading(s) it doesn't know; use only ${Object.keys(KINDS).join(', ')}`);
  return Object.entries(data).flatMap(([kind, v]) => [].concat(v).map((text, i) => { if (typeof text !== 'string' || !text.trim()) bad(kind, i, 'is empty'); return { kind: KINDS[kind], ...MAKE[kind](text, i) }; }));
}

/** Reads the file. Throws, in plain words and without quoting it, if it is missing, broken or can't be kept private. */
export function readDetails(file, { uploadsDir = null, log = () => {} } = {}) {
  const say = (why) => { throw new Error(`your private details file (${file}) can't be used: ${why}`); };
  if (typeof file !== 'string' || !file) throw new Error('"detailsFile" in the settings should be the location of a file');
  const at = path.resolve(file.replace(/^~(?=\/|$)/, os.homedir())); let real; let raw; let data;
  try { real = fs.realpathSync(at); } catch { say('it is not there'); }
  const st = fs.statSync(real);
  if (!st.isFile()) say('it is not a file');
  if (uploadsDir) { let up = path.resolve(uploadsDir); try { up = fs.realpathSync(up); } catch { /* not made yet */ } if (`${real}/`.startsWith(`${up}/`)) say('it is in the uploads folder, where the agent can reach it. Move it'); }
  if (st.mode & 0o077) { try { fs.chmodSync(real, 0o600); } catch { say('other people on this machine can read it, and that could not be changed'); } log('warn', 'your private details file could be read by others on this machine; made it private', {}); }
  try { raw = fs.readFileSync(real, 'utf8'); } catch { say('it could not be read'); }
  try { data = JSON.parse(raw); } catch { say('it is not valid JSON (often a missing comma or quote mark)'); }
  let list; try { list = compileDetails(data); } catch (e) { say(e.message); }
  return createDetails(list);
}

const HIDDEN = '(hidden)';
export function createDetails(list) {
  const has = (s) => find(s, list).length > 0;
  /** The same address with the details gone: site, path if it is clean, and field names. */
  function hideUrl(text) {
    let u; try { u = new URL(text); } catch { return `${HIDDEN}: carries your ${find(text, list).join(' and ')}`; }
    let host = u.host; while (has(host) && host.includes('.')) host = host.slice(host.indexOf('.') + 1);
    if (has(host)) host = HIDDEN;
    const base = `${u.protocol}//${host}`; const place = has(u.pathname) || has(base + u.pathname) ? `/${HIDDEN}` : u.pathname;
    const names = [...new Set(u.searchParams.keys())].map((n) => (has(n) ? HIDDEN : encodeURIComponent(n))).join('=hidden&');
    const out = base + place + (names ? `?${names}=hidden` : '');
    return has(out) ? `${base}/${HIDDEN}` : out;
  }
  /** Any text, list or record, with every piece that carries a detail replaced. For everything that is written or shown. */
  function hide(v, depth = 0) {
    if (typeof v === 'string') return has(v) ? hideUrl(v) : v;
    if (!v || typeof v !== 'object' || depth > 8) return v;
    if (Array.isArray(v)) return v.map((x) => hide(x, depth + 1));
    if (Object.getPrototypeOf(v) !== Object.prototype) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [has(k) ? HIDDEN : k, hide(x, depth + 1)]));
  }
  return { list, find: (text) => find(text, list), hide: list.length ? hide : (v) => v, count: list.length };
}
