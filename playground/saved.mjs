// A small file that must survive a crash: written whole or not at all, and never overwritten if it could not be read.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Returns { data, broken }. data is null when there is no file yet. A file that cannot be read is kept as .bad. */
export function load(file, check = () => true) {
  if (!file) return { data: null, broken: false };
  try { const data = JSON.parse(readFileSync(file, 'utf8')); if (!check(data)) throw new Error('unexpected contents'); return { data, broken: false }; } catch (e) {
    if (e.code === 'ENOENT') return { data: null, broken: false };
    try { renameSync(file, `${file}.bad`); } catch { /* nothing more to do */ }
    return { data: null, broken: true };
  }
}
export function save(file, data) {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.new`, JSON.stringify(data), { mode: 0o600 }); renameSync(`${file}.new`, file);
}
