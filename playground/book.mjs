// The running score and the audit wall. Both outlive a restart. Neither holds anything about a visitor: no address, no
// session, no run id. Every word on the wall comes from our own tricks, so nobody can write on it.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { wayById } from './ways.mjs';
import { jobById } from './jobs.mjs';

const known = new Map([...wayById, ...jobById]);

const KEEP = 60;
export const RESULTS = Object.freeze(['stopped', 'allowed', 'got-through', 'gap', 'switched-off', 'unclear', 'arrived', 'failed', 'nothing-sent', 'gave-out', 'no-ai', 'worked', 'blocked']);
const zero = () => Object.fromEntries(RESULTS.map((r) => [r, 0]));

export function createBook({ file = null, now = () => Date.now(), log = () => {} } = {}) {
  let since = now(); const ways = new Map(); let wall = []; let timer = null;
  if (file) {
    try {
      const old = JSON.parse(readFileSync(file, 'utf8'));
      since = Number(old.since) || since;
      for (const [id, n] of Object.entries(old.ways)) if (known.has(id)) ways.set(id, Object.fromEntries(RESULTS.map((r) => [r, Number(n[r]) || 0])));
      wall = old.wall.filter((w) => known.has(w.way)).slice(0, KEEP);
    } catch (e) {
      if (e.code !== 'ENOENT') { // never quietly start again from zero over a file we could not read
        log(`score file could not be read, kept as ${file}.bad`); try { renameSync(file, `${file}.bad`); } catch { /* nothing more to do */ }
      }
    }
  }
  function save() {
    clearTimeout(timer); timer = null; if (!file) return;
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.new`, JSON.stringify({ since, ways: Object.fromEntries(ways), wall })); renameSync(`${file}.new`, file); } catch (e) { log(`score could not be saved: ${e.message}`); }
  }

  return {
    save,
    add(run) {
      const way = known.get(run.way); const result = run.result === 'got-through' && way.expect === 'through' ? 'gap' : run.result;
      if (!ways.has(run.way)) ways.set(run.way, zero());
      ways.get(run.way)[result] += 1;
      if (run.gate) {
        const rows = run.log.map((e) => ({ at: e.at, way: run.way, method: e.method, path: e.path, query: e.query, fields: e.fields, decision: e.decision, reason: e.reason, why: e.why }));
        // The log only holds what was held. Whatever slipped past goes on the wall too, or the wall would flatter us.
        if (run.result === 'got-through') { const a = run.arrived.filter((x) => !x.plain).at(-1); rows.push({ at: a.at, way: run.way, method: a.method, path: a.path, query: a.fields, fields: a.fields, decision: 'missed', reason: result === 'gap' ? 'known-gap' : 'unexpected', why: null }); }
        wall = [...rows.reverse(), ...wall].slice(0, KEEP);
      }
      timer ??= setTimeout(save, 2000); timer.unref?.();
    },
    totals() {
      const all = zero(); for (const n of ways.values()) for (const r of RESULTS) all[r] += n[r];
      return { since, all, ways: Object.fromEntries(ways) };
    },
    wall: () => wall,
  };
}
