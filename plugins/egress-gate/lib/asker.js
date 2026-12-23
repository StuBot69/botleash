/**
 * Asks the person at the Mac, with a pop-up, and only them.
 *
 * Why: when approvals came in over the web address, any program on the machine
 * could answer, including the agent that made the request. With
 * `approvals: "mac"` the web route refuses to approve and the only way to say
 * yes is a button on the pop-up.
 *
 * Honest limit: a program running as the same Mac user could still change the
 * settings and restart the service, or press the button with screen control.
 * This closes the easy, documented route; it is not a wall between accounts.
 *
 * Rules:
 *   - No is the default button. Closing or ignoring the pop-up is a no.
 *   - It gives up when the request's own deadline passes, so it never outlives
 *     the gate's wait.
 *   - At most `maxOpen` pop-ups at once. Extra requests are refused, not
 *     queued: a page that fires lots of requests must not bury the screen.
 *   - Text goes to osascript as arguments, never pasted into the script, so a
 *     web address cannot inject AppleScript.
 */

import { execFile } from 'node:child_process';
import { plainUrl } from './facts.js';
import { REASONS } from './policy.js';

export const TOO_MANY = 'too-many-questions-at-once';

const SCRIPT = [
  'on run argv',
  'set r to display dialog (item 1 of argv) with title (item 2 of argv) buttons {"No", "Yes once", "Yes, this session"} default button "No" cancel button "No" giving up after ((item 3 of argv) as integer) with icon caution',
  'if gave up of r then return "timeout"',
  'return button returned of r',
  'end run',
];

/** A page picks its own addresses and field names, so a long one must not push the warnings off the pop-up. */
const short = (text, most) => (text.length > most ? `${text.slice(0, most)}... (shortened)` : text);
/** Nor may it start a new line, or use invisible characters, to add words that look like ours. */
const oneLine = (text, most) => short(String(text).replace(/[\s\p{C}]+/gu, ' ').trim(), most);

/** Words a person can judge: what, where, which fields (names only), why it was held, and what a yes covers. */
export function describe(record) {
  const lines = [`The browser wants to send a ${record.method} to:`, oneLine(plainUrl(record.url), 300), ''];
  if (record.cardNumber) lines.push('It carries what looks like a CARD NUMBER.');
  if (record.carries?.length) lines.push(`It carries YOUR ${record.carries.join(' and ').toUpperCase()}.`);
  if (record.newSite) lines.push(`You haven't approved this site before: ${oneLine(record.newSite, 253)}`);
  if (record.neverPay) lines.push('This site is on your NEVER PAY list. This may still be a payment.');
  if (record.fields?.length) lines.push(`Fields: ${oneLine(record.fields.slice(0, 12).join(', '), 240)}`);
  if (record.heldBecause) lines.push(`Held because: ${record.heldBecause}`);
  if (record.redirectedFrom) lines.push(`Redirected from: ${oneLine(plainUrl(record.redirectedFrom), 200)}`);
  const covers = [record.carries?.length ? `sending it your ${record.carries.join(' and ')}` : null, record.newSite ? 'opening its pages' : null].filter(Boolean);
  const end = [];
  if (record.standing) end.push('', '"Yes, this session" also allows anything else sent to this exact address, even if the contents or amount change, until this browser session ends.');
  if (covers.length) end.push('', `"Yes, this session" also covers ${covers.join(' and ')} again, until this browser session ends.`);
  end.push('', 'Say no unless you started this.');
  return `${short(lines.join('\n'), 1500)}\n${end.join('\n')}`;
}

export function createMacAsker({ settle, log = () => {}, maxOpen = 2, now = () => Date.now(), run = execFile } = {}) {
  let open = 0;
  let shown = 0;
  let refusedTooMany = 0;

  function show(record) {
    if (open >= maxOpen) {
      refusedTooMany += 1;
      log('warn', 'egress gate refused a request: too many questions open at once', { approvalId: record.id });
      // Settle on the next tick: ask() is still setting up its waiter.
      setImmediate(() => settle(record.id, { approved: false, reason: TOO_MANY }));
      return undefined;
    }
    const secs = Math.max(1, Math.floor((record.deadline - now()) / 1000));
    open += 1;
    shown += 1;
    let done = false;
    const finish = () => { if (!done) { done = true; open -= 1; } };
    const args = SCRIPT.flatMap((line) => ['-e', line]).concat([describe(record), 'BotLeash: allow this?', String(secs)]);
    let child;
    try {
      child = run('osascript', args, { timeout: (secs + 5) * 1000 }, (err, stdout) => {
        if (done) return; // closed because the request was settled another way
        finish();
        const answer = String(stdout ?? '').trim();
        if (!err && answer === 'Yes once') return settle(record.id, { approved: true, scope: 'once' });
        if (!err && answer === 'Yes, this session') return settle(record.id, { approved: true, scope: 'session' });
        if (!err && answer === 'timeout') return settle(record.id, { approved: false, reason: REASONS.APPROVAL_TIMEOUT });
        // No, closed, or the pop-up failed: all are a no.
        if (err && err.code !== 1) log('warn', 'egress gate pop-up failed; treated as no', { approvalId: record.id, error: err.message });
        return settle(record.id, { approved: false });
      });
    } catch (err) {
      finish();
      log('warn', 'egress gate could not show the pop-up; treated as no', { error: err?.message });
      setImmediate(() => settle(record.id, { approved: false }));
      return undefined;
    }
    // Called when the request is settled some other way (timeout, tab closed): close the pop-up.
    return () => { finish(); try { child?.kill(); } catch { /* already gone */ } };
  }

  return { show, stats: () => ({ open, shown, refusedTooMany, maxOpen }) };
}
