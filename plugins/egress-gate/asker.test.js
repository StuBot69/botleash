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
