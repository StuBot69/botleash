/** The lasting copy of the decision log: one JSON line each, one file a day, readable only by this user.
 *  Addresses are stored with their values removed. Contents were never in the row to begin with. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { plainUrl } from './facts.js';

export function createDiary({ dir, keepDays = 90, log = () => {} }) {
  const root = dir.replace(/^~(?=\/|$)/, os.homedir());
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const old = Date.now() - keepDays * 864e5;
  for (const f of fs.readdirSync(root)) if (/^decisions-\d{4}-\d\d-\d\d\.jsonl$/.test(f) && Date.parse(f.slice(10, 20)) < old) fs.rmSync(path.join(root, f));
  let failed = false;
  return (row) => {
    const at = new Date(row.at).toISOString();
    try {
      fs.appendFileSync(path.join(root, `decisions-${at.slice(0, 10)}.jsonl`), `${JSON.stringify({ ...row, at, url: plainUrl(row.url) })}\n`, { mode: 0o600 });
    } catch (err) {
      if (!failed) log('error', 'decision diary could not be written', { error: err?.message });
      failed = true;
    }
  };
}
