import path from 'node:path';
import {repoRoot} from './paths.mjs';

// Use Chromium's unified headless mode so the real Hydra shell still renders.
export const headless = !process.argv.includes('--headed');
export const displayArgs = headless ? ['--headless'] : [];
export const browserBinary = process.env.HYDRA_TEST_BINARY ||
  path.join(repoRoot, '.local/chromium/src/out/Hydra/Chromium.app/Contents/MacOS/Chromium');
if (headless && process.argv.includes('--pause-on-failure')) {
  throw new Error('--pause-on-failure requires --headed so the test window can be inspected and closed.');
}
console.log(`Browser tests: ${headless ? 'headless' : 'headed'} (${browserBinary})`);
