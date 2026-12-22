import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolveCamoufox } from '../../plugins/egress-gate/test-helpers.js';

/**
 * Extra env for a test server, so it starts a browser that is really installed.
 *
 * camoufox-js only looks at the top of its cache folder. Other installers put the
 * browser in browsers/official/<version>/ and leave the top incomplete; every
 * browser-backed request then answers 500. An explicit CAMOUFOX_EXECUTABLE or a
 * complete default install is left alone. If nothing runnable is found this adds
 * nothing, and the tests still fail.
 */
export function browserEnv(cfg) {
  if (cfg.camoufoxExecutablePath) return {};
  const resources = process.platform === 'darwin'
    ? join(cfg.camoufoxCacheDir, 'Camoufox.app', 'Contents', 'Resources')
    : cfg.camoufoxCacheDir;
  if (existsSync(join(resources, 'properties.json'))) return {};
  const { bin } = resolveCamoufox();
  return bin ? { CAMOUFOX_EXECUTABLE: bin } : {};
}
