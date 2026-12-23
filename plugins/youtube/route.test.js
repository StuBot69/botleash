/** The downloader runs outside the browser, where the egress gate cannot see it, so only the video's id may reach it. */
import { expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from './index.js';

test('nothing but the video id reaches the downloader', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-route-')); const log = path.join(dir, 'args'); const before = process.env.PATH;
  fs.writeFileSync(path.join(dir, 'yt-dlp'), `#!/bin/sh\necho "$@" >> "${log}"\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && echo '{"events":[{"tStartMs":0,"segs":[{"utf8":"hello"}]}]}' > "$(dirname "$2")/abcdefghijk.en.json3"; shift; done\necho title\n`, { mode: 0o755 });
  try {
    process.env.PATH = `${dir}:${before}`; let route;
    await register({ post: (_p, _m, h) => { route = h; } }, { log() {}, config: {}, validateUrl: () => null, safeError: String, buildProxyUrl: () => null, failuresTotal: { labels: () => ({ inc() {} }) } });
    let said; await route({ body: { url: 'https://youtube.com/watch?v=abcdefghijk&z=SECRET#SECRET' } }, { json: (b) => { said = b; }, status() { return this; } });
    expect(said).toMatchObject({ status: 'ok' }); const args = fs.readFileSync(log, 'utf8'); expect(args).toContain('https://www.youtube.com/watch?v=abcdefghijk'); expect(args).not.toContain('SECRET');
  } finally { process.env.PATH = before; fs.rmSync(dir, { recursive: true, force: true }); }
});
