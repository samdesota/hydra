import path from 'node:path';
import {createNodeDriver} from '@pandacss/dev/node';

// Panda CSS for `@hydra/app-kit/css`. The kit owns the config and the generated
// typed helpers (ui/css/styled-system); an app build only extracts the `css()`
// calls in the app's source and emits the matching atomic CSS.
export const cssConfigPath = kitDirectory => path.join(kitDirectory, 'ui/css/panda.config.mjs');
const sources = ['**/*.{ts,tsx,js,jsx,mjs,mts}'];
const ignored = ['**/node_modules/**', '.hydra/**', '**/*.d.ts'];

/** Returns the CSS for every `@hydra/app-kit/css` style used under `directory`. */
export async function generateAppCss(directory, {kitDirectory, include = sources, exclude = ignored} = {}) {
  const driver = await createNodeDriver({cwd: directory, configPath: cssConfigPath(kitDirectory), include});
  driver.parseFiles({include, exclude, cwd: directory});
  const output = driver.cssgen({});
  const errors = output.diagnostics.filter(item => item.severity === 'error');
  if (errors.length) throw new Error('CSS extraction failed:\n' + errors.map(item => (item.file ? path.relative(directory, item.file) + ': ' : '') + item.message).join('\n'));
  return output.css;
}
