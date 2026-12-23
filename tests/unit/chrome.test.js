import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromeLaunchOptions, findChrome } from '../../lib/chrome.js';
import { findOurChrome } from '../../lib/chrome-watch.js';
import { loadConfig } from '../../lib/config.js';

describe('Chrome as the browser', () => {
  test('uses the Chrome already here, and says so plainly when there is none', () => {
    expect(findChrome({ platform: 'darwin', home: '/h', exists: (p) => p.startsWith('/h/') })).toMatch(/^\/h\/Applications\/Google Chrome\.app/);
    expect(() => findChrome({ platform: 'linux', exists: () => false })).toThrow(/not found.*CAMOFOX_CHROME_EXECUTABLE/);
    expect(() => findChrome({ configured: '/nope', platform: 'darwin', exists: (p) => p !== '/nope' })).toThrow('/nope'); // never quietly another one
  });
  test("keeps Chrome's sandbox and passes on the gate's proxy and locks", () => {
    expect(chromeLaunchOptions({ executablePath: '/c', extra: { args: ['--x'], proxy: { server: 'p' } } })).toMatchObject({ chromiumSandbox: true, headless: true, proxy: { server: 'p' }, args: expect.arrayContaining(['--x']) });
  });
  test('Camoufox unless asked for by name; a typo stops the server', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-')); const f = path.join(dir, 'c.json'); const get = (o) => { fs.writeFileSync(f, JSON.stringify(o)); return loadConfig({ configPath: f }).browserEngine; };
    try { expect(get({})).toBe('camoufox'); expect(get({ browser: { engine: 'chrome' } })).toBe('chrome'); expect(() => get({ browser: { engine: 'crome' } })).toThrow('camoufox or chrome'); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  test("only ever finds a Chrome this server started, never the person's own", () => {
    const own = '  10     1 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome'; const other = '  11    99 /x/Google Chrome --user-data-dir=/tmp/playwright_chromiumdev_profile-AAA about:blank';
    const mine = '  12    50 /x/Google Chrome --a --user-data-dir=/tmp/playwright_chromiumdev_profile-BbB1 --b'; const real = '  13    50 /x/Google Chrome --user-data-dir=/Users/x/Library/Chrome';
    expect(findOurChrome([own, other, real].join('\n'), 50)).toBe(null); expect(findOurChrome([own, other, mine, real].join('\n'), 50)).toEqual({ pid: 12, profile: '/tmp/playwright_chromiumdev_profile-BbB1' });
  });
});
