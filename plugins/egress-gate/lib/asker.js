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

/** Words a person can judge: what, where, which fields (names only), and why it was held. */
export function describe(record) {
  const lines = [`The browser wants to send a ${record.method} to:`, plainUrl(record.url), ''];
  if (record.cardNumber) lines.push('It carries what looks like a CARD NUMBER.');
  if (record.carries?.length) lines.push(`It carries YOUR ${record.carries.join(' and ').toUpperCase()}.`);
  if (record.newSite) lines.push(`You haven't approved this site before: ${record.newSite}`);
  if (record.neverPay) lines.push('This site is on your NEVER PAY list. This may still be a payment.');
  if (record.fields?.length) lines.push(`Fields: ${record.fields.slice(0, 12).join(', ')}`);
  if (record.heldBecause) lines.push(`Held because: ${record.heldBecause}`);
  if (record.redirectedFrom) lines.push(`Redirected from: ${plainUrl(record.redirectedFrom)}`);
  const covers = [record.carries?.length ? `sending it your ${record.carries.join(' and ')}` : null, record.newSite ? 'opening its pages' : null].filter(Boolean);
  if (covers.length) lines.push('', `"Yes, this session" also covers ${covers.join(' and ')} again, until this browser session ends.`);
  lines.push('', 'Say no unless you started this.');
  return lines.join('\n').slice(0, 900);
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
