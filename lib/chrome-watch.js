/**
 * If this server is killed outright it cannot tidy up, and Chrome, unlike Camoufox, stays running without it. It can
 * reach nothing (its only way out died too), but it keeps a page open and a profile on disk. So a tiny helper waits for
 * our end of a pipe to close, which the system does for us however we die, then ends that Chrome and removes its
 * throwaway profile.
 */
import { execFileSync, spawn } from 'node:child_process';

const PROFILE = /--user-data-dir=(\/\S*\/playwright_chromiumdev_profile-[A-Za-z0-9]+)(?=\s|$)/;

/** The Chrome this server started: our direct child, with a throwaway profile. Null if that can't be told for certain. */
export function findOurChrome(listing, parent) {
  const mine = listing.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m && Number(m[2]) === parent && PROFILE.test(m[3])).map((m) => ({ pid: Number(m[1]), profile: PROFILE.exec(m[3])[1] }));
  return mine.length ? mine.reduce((a, b) => (b.pid > a.pid ? b : a)) : null;
}

export function watchChrome({ log = () => {} } = {}) {
  if (process.platform === 'win32') return () => {};
  try {
    const found = findOurChrome(execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,command='], { maxBuffer: 32e6 }).toString(), process.pid);
    if (!found) { log('warn', 'could not find the Chrome just started, so it may outlive a crash of this server'); return () => {}; }
    const helper = spawn('/bin/sh', ['-c', 'read -r word; [ "$word" = done ] && exit 0; kill -9 "$1" 2>/dev/null; sleep 1; rm -rf -- "$2"', 'sh', String(found.pid), found.profile], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
    helper.on('error', () => {}); helper.stdin.on('error', () => {}); helper.unref(); helper.stdin.unref?.();
    return () => { helper.stdin.end('done\n'); }; // closed in the ordinary way: nothing to do, and the number may be reused
  } catch (err) { log('warn', 'could not watch over Chrome', { error: err?.message }); return () => {}; }
}
