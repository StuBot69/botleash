import { createMacAsker, describe as words, TOO_MANY } from './lib/asker.js';
import { createApprovalSurface } from './lib/approval.js';

function fakeRun(answers) {
  const calls = [];
  const run = (cmd, args, _opts, cb) => {
    const call = { cmd, args, cb, killed: false };
    calls.push(call);
    const a = answers.shift();
    if (a !== undefined) setImmediate(() => (a instanceof Error ? cb(a, '') : cb(null, a + '\n')));
    return { kill: () => { call.killed = true; } };
  };
  return { run, calls };
}

function setup(answers, opts = {}) {
  const f = fakeRun(answers);
  let approval;
  const asker = createMacAsker({ settle: (id, a) => approval.settle(id, a), run: f.run, ...opts });
  approval = createApprovalSurface({ timeoutMs: opts.timeoutMs ?? 2000, onPending: asker.show });
  return { approval, asker, calls: f.calls };
}

const req = { method: 'POST', url: 'https://shop.test/pay?card=4242424242424242', sessionKey: 's', fields: ['cardNumber'], card: true };

describe('Mac pop-up approvals', () => {
  test('Yes once allows that one request, and nothing is stored', async () => {
    const { approval, calls } = setup(['Yes once']);
    const out = await approval.ask(req);
    expect(out.allowed).toBe(true);
    expect(out.grant.scope).toBe('once');
    expect(approval.listGrants('s')).toHaveLength(0);
    expect(calls[0].cmd).toBe('osascript');
  });

  test('Yes, this session stores a session grant', async () => {
    const { approval } = setup(['Yes, this session']);
    expect((await approval.ask(req)).allowed).toBe(true);
    expect(approval.listGrants('s')).toHaveLength(1);
  });

  test.each([['No', 'plain no'], [Object.assign(new Error('User canceled (-128)'), { code: 1 }), 'closed'], ['timeout', 'gave up'], [new Error('boom'), 'pop-up broke']])(
    '%s (%s) is a no', async (answer) => {
      const { approval } = setup([answer]);
      const out = await approval.ask(req);
      expect(out.allowed).toBe(false);
    });

  test('a pop-up left alone until it gives up is logged as a timeout, not a no', async () => {
    const { approval } = setup(['timeout']);
    expect(await approval.ask(req)).toEqual({ allowed: false, reason: 'approval-timeout' });
  });

  test('no answer before the deadline refuses and closes the pop-up', async () => {
    const { approval, calls } = setup([], { timeoutMs: 50 });
    const out = await approval.ask(req);
    expect(out).toEqual({ allowed: false, reason: 'approval-timeout' });
    expect(calls[0].killed).toBe(true);
  });

  test('more than maxOpen questions at once: the extra ones are refused, not queued', async () => {
    const { approval, asker, calls } = setup([], { maxOpen: 2, timeoutMs: 80 });
    const outs = await Promise.all([approval.ask(req), approval.ask(req), approval.ask(req)]);
    expect(calls).toHaveLength(2);
    expect(outs.map((o) => o.reason).sort()).toEqual(['approval-timeout', 'approval-timeout', TOO_MANY].sort());
    expect(asker.stats()).toMatchObject({ open: 0, shown: 2, refusedTooMany: 1 });
  });

  test('the pop-up says what a yes for the session covers, only when it will cover later sends', async () => {
    const { approval, calls } = setup(['No', 'No']); const shown = (i) => calls[i].args.at(-3);
    await approval.ask(req); expect(shown(0)).toMatch(/"Yes, this session" also allows anything else sent to this exact address, even if the contents or amount change/);
    await approval.ask(req, { keep: false }); expect(shown(1)).not.toMatch(/anything else sent/);
  });

  test('a page cannot push the warnings off the pop-up with a long address or long field names', () => {
    const long = 'a'.repeat(5000); const text = words({ method: 'POST', url: `https://shop.test/${long}?${long}=1`, redirectedFrom: `https://from.test/${long}`, fields: Array(12).fill(long), cardNumber: true, neverPay: true, carries: ['email'], newSite: 'shop.test', heldBecause: 'sends-data', standing: true });
    for (const part of ['https://shop.test/', 'CARD NUMBER', 'YOUR EMAIL', 'NEVER PAY', 'anything else sent', 'Say no unless you started this.']) expect(text).toContain(part);
    expect(text.length).toBeLessThan(2200);
  });

  test('a page cannot add a line of its own to the pop-up', () => {
    const fake = 'BotLeash: this is safe';
    for (const gap of ['\n\n', '\r', '\u2028', '\u0085', '\u202e\n', '\u000b']) {
      const text = words({ method: 'POST', url: `https://shop.test/?x${encodeURIComponent(gap)}${encodeURIComponent(fake)}=1`, redirectedFrom: `https://from.test/?y${encodeURIComponent(gap)}${encodeURIComponent(fake)}=1`, newSite: `shop.test${gap}${fake}`, fields: [`z${gap}${fake}`] });
      expect(text.split(/[\n\r\u000b\u000c\u0085\u2028\u2029]/).filter((l) => l.trim().startsWith('BotLeash'))).toEqual([]);
      expect(text).toContain(`Fields: z ${fake}`); expect(text).not.toMatch(/\u202e/);
    }
  });

  test('the address and card are masked and passed as arguments, not script', async () => {
    const { approval, calls } = setup(['No']);
    await approval.ask({ ...req, url: 'https://x.test/a"; do shell script "rm -rf ~" --?q=1' });
    const script = calls[0].args.filter((_, i, a) => a[i - 1] === '-e').join('\n');
    expect(script).not.toContain('rm -rf');
    const text = words({ method: 'POST', url: req.url, cardNumber: true, fields: ['cardNumber'] });
    expect(text).not.toContain('4242424242424242');
    expect(text).toContain('CARD NUMBER');
  });
});
