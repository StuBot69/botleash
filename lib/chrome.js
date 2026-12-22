/**
 * Running the Google Chrome this person already has, instead of Camoufox. Nothing is downloaded or bundled.
 * Every launch gets a throwaway profile: the person's own Chrome, its sign-ins and its history are never touched.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const PLACES = {
  darwin: (home) => ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')],
  linux: () => ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/opt/google/chrome/chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
};

export function findChrome({ configured = null, platform = process.platform, home = '', exists = existsSync } = {}) {
  if (configured) {
    if (exists(configured)) return configured;
    throw new Error(`Chrome was not found at ${configured}. Check browser.executablePath or CAMOFOX_CHROME_EXECUTABLE.`);
  }
  const found = (PLACES[platform]?.(home) ?? []).find((p) => exists(p));
  if (!found) throw new Error('Google Chrome was not found. Install it, or say where it is with CAMOFOX_CHROME_EXECUTABLE.');
  return found;
}

/** extra: what plugins asked for at browser:configuring. The egress gate's proxy and locks arrive this way. */
export function chromeLaunchOptions({ executablePath, headless = true, extra = {} }) {
  return {
    executablePath, headless,
    chromiumSandbox: true, // Playwright turns Chrome's own sandbox off unless told not to
    args: ['--no-first-run', '--no-default-browser-check', ...(extra.args ?? [])],
    ...(extra.proxy && { proxy: extra.proxy }),
    // The server owns shutdown; see the same three lines for Camoufox in server.js.
    handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false,
  };
}
