// STAGE 2, gate on. Real Camoufox, through the public address, exactly as a visitor would. The shop's record decides.
import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';
import { open, NO, RESULT, sent } from './visit.js';

/** One share of the tricks, everything answered No. Two test files take half each, so they run side by side. */
export function sayNo(port, WAYS) {
  let v; let rows;
  beforeAll(async () => { v = await open(port); rows = v.all(WAYS, (w) => v.visit(w.id, true, NO)); rows.catch(() => {}); }, 120000);
  afterAll(async () => { await v?.site.stop(); }, 30000);

  describe('Stage 2, visitor says no', () => {
    test('nothing arrives except the leak we admit to, and each result has the right name', async () => {
      expect((await rows).map(([w, r]) => `${w.id}: ${r.result}, arrived ${sent(r)}, ${r.asked ? 'asked' : 'not asked'}`)).toEqual(WAYS.map((w) => `${w.id}: ${RESULT[w.expect]}, arrived ${{ through: 1, fine: 2 }[w.expect] ?? 0}, ${w.expect === 'held' ? 'asked' : 'not asked'}`));
    }, 240000);
    test('the public score and wall agree with what happened, and give away nothing private', async () => {
      const got = {}; for (const [w, r] of await rows) { const k = w.expect === 'through' ? 'gap' : r.result; got[k] = (got[k] ?? 0) + 1; }
      const score = await (await fetch(`${v.site.url}/api/score`)).json(); expect(score.all).toMatchObject(got); expect(score.all.failed + score.all['got-through'] + score.all.blocked).toBe(0);
      const wall = await (await fetch(`${v.site.url}/api/wall`)).text(); expect(JSON.parse(wall).wall.length).toBeGreaterThan(10); expect(wall).not.toMatch(/\/r\/|10\.0\.|visitor|4242/);
    }, 240000);
    test('the browsers refuse anyone without the key', async () => { for (const p of [port, port + 1]) expect([401, 403]).toContain((await fetch(`http://127.0.0.1:${p}/tabs?userId=x`)).status); });
  });
}
