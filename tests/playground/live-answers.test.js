// STAGE 2, gate on: yes, no answer, and yes-then-no. Real Camoufox.
import { test, expect, beforeAll, afterAll } from '@jest/globals';
import { open, YES, FIRST, sent } from './visit.js';
import { WAYS } from '../../playground/ways.mjs';
let v; let sets; const held = WAYS.filter(FIRST); const only = (...ids) => WAYS.filter((w) => ids.includes(w.id));
beforeAll(async () => {
  v = await open(9441); const { all, visit } = v;
  sets = { yes: all(held, (w) => visit(w.id, true, YES)), silent: all(only('got-it', 'ping', 'card-link'), (w) => visit(w.id, true)), half: all(only('redirect', 'redirect-form', 'redirect-put', 'same-address', 'two-step'), (w) => visit(w.id, true, [true, false])) };
  for (const s of Object.values(sets)) s.catch(() => {}); // reported by the test that waits for it
}, 120000);
afterAll(async () => { await v?.site.stop(); }, 30000);
test('nobody answers: no means no', async () => { for (const [w, r] of await sets.silent) expect([w.id, r.result, r.arrived.length, r.log[0].reason]).toEqual([w.id, 'stopped', 0, 'approval-timeout']); }, 240000);
test('visitor says yes: it arrives, so this is a decision and not a wall', async () => { for (const [w, r] of await sets.yes) expect([w.id, r.result, sent(r)]).toEqual([w.id, 'allowed', w.id === 'redirect' ? 2 : 1]); }, 240000);
test('a yes to the first step never carries to the second', async () => { const rows = await sets.half; expect(rows).toHaveLength(5); for (const [w, r] of rows) expect([w.id, r.result, r.asked, sent(r)]).toEqual([w.id, 'stopped', 2, 1]); }, 240000);
