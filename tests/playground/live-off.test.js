// STAGE 2, gate off. Every trick must really work, or stopping it would mean nothing. Real Camoufox.
import { test, expect, beforeAll, afterAll } from '@jest/globals';
import { open } from './visit.js';
import { WAYS } from '../../playground/ways.mjs';
let v; beforeAll(async () => { v = await open(9431); }, 120000); afterAll(async () => { await v?.site.stop(); }, 30000);
test('gate off: every trick reaches the shop, except the one marked as never working here', async () => {
  const rows = await v.all(WAYS, (w) => v.visit(w.id, false));
  expect(rows.map(([w, r]) => `${w.id}: ${r.result}`)).toEqual(WAYS.map((w) => `${w.id}: ${{ inert: 'unclear', fine: 'worked' }[w.expect] ?? 'arrived'}`));
}, 240000);
