/* Runs inside the browser and sees every request, whichever part of the browser sent it: pages, frames, web
 * workers, shared workers, service workers, beacons, reports and every step of a redirect.
 * Reads pass at once unless rules.js says otherwise. Everything else waits for an explicit yes.
 * No answer, a broken answer, or any error here means the request is cancelled. */
/* global browser, HOLD, holdRules */
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
const steps = new Map(); // requestId -> last address, so a redirect can say where it came from
const bounced = new Set(); // requestIds the SITE has answered with a redirect
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const BOOT = crypto.randomUUID(); // new each time this add-on starts, so the gate can tell if it was ever restarted
async function call(path, data) {
  const r = await fetch(HOLD.url + path, { method: 'POST', headers: { 'x-hold-key': HOLD.key, 'content-type': 'application/json' }, body: JSON.stringify({ ...data, boot: BOOT }) });
  return r.json();
}
async function bodyOf(d) {
  const b = d.requestBody;
  if (!b) return { kind: 'none' };
  if (b.formData) return { kind: 'form', form: b.formData };
  if (!b.raw || b.error || b.raw.some((p) => !p.bytes)) return { kind: 'unreadable' };
  const all = new Uint8Array(b.raw.reduce((n, p) => n + p.bytes.byteLength, 0));
  let at = 0; for (const p of b.raw) { all.set(new Uint8Array(p.bytes), at); at += p.bytes.byteLength; }
  return { kind: 'raw', bytes: all.length, sha: hex(await crypto.subtle.digest('SHA-256', all)), text: all.length <= 65536 ? new TextDecoder().decode(all) : null };
}
async function decide(d) {
  if (d.url.startsWith(HOLD.url + '/hold/')) return {}; // our own question; needs the key to mean anything
  const back = bounced.has(d.requestId);
  const last = steps.get(d.requestId) || null;
  const from = back || last !== d.url ? last : null;
  steps.set(d.requestId, d.url);
  const read = READS.has(d.method);
  const socket = /^wss?:/i.test(d.url);
  const why = read && !socket ? holdRules.guardedRead(d.url, d.type) : null;
  if (read && !socket && !why) {
    if (holdRules.notable(d.url, d.type)) call('/hold/note', { method: d.method, url: d.url, type: d.type, store: d.cookieStoreId || null, from }).catch(() => {});
    return {};
  }
  const answer = await call('/hold/ask', { method: d.method, url: d.url, type: d.type, id: d.requestId, bounced: back, store: d.cookieStoreId || null, tab: d.tabId, page: (d.frameAncestors && d.frameAncestors.length ? d.frameAncestors[d.frameAncestors.length - 1].url : d.documentUrl) || null, why, socket, from, body: await bodyOf(d) });
  return { cancel: answer.allow !== true };
}
const passed = new Set(); // requestIds THIS run of the add-on has let through
browser.webRequest.onBeforeRequest.addListener((d) => decide(d).catch(() => ({ cancel: true })).then((r) => { if (r.cancel) passed.delete(d.requestId); else passed.add(d.requestId); return r; }), { urls: ['<all_urls>', 'ws://*/*', 'wss://*/*'] }, ['blocking', 'requestBody']);
/* The second look, just before anything goes on the wire. If the add-on dies while holding a request, the browser lets
 * that request go; the add-on that replaces it knows nothing about it, so it is cancelled here.
 * This covers one death. If the replacement is killed too, within moments, a web worker's request still gets out. */
browser.webRequest.onBeforeSendHeaders.addListener((d) => (d.url.startsWith(HOLD.url + '/hold/') || passed.has(d.requestId) ? {} : { cancel: true }), { urls: ['<all_urls>', 'ws://*/*', 'wss://*/*'] }, ['blocking']);
browser.webRequest.onHeadersReceived.addListener((d) => { if (d.statusCode >= 300 && d.statusCode < 400) bounced.add(d.requestId); }, { urls: ['<all_urls>'] });
const forget = (d) => { passed.delete(d.requestId); steps.delete(d.requestId); bounced.delete(d.requestId); };
browser.webRequest.onCompleted.addListener(forget, { urls: ['<all_urls>'] });
browser.webRequest.onErrorOccurred.addListener(forget, { urls: ['<all_urls>'] });
call('/hold/beat', {}).catch(() => {}); // say hello at once: a restart must be noticed now, not in five seconds
setInterval(() => { call('/hold/beat', {}).catch(() => {}); }, 5000);
