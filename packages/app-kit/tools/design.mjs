#!/usr/bin/env node
// App design-system sandbox. `npm run design` serves it with live rebuilds;
// `--build` writes a static copy. Output: <repo>/.local/app-kit-design.
import {context, transform} from 'esbuild';
import {transformAsync} from '@babel/core';
import solid from 'babel-preset-solid';
import {appendFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import {generateAppCss} from './css.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const kit = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.resolve(kit, '../../.local/app-kit-design');
const buildOnly = process.argv.includes('--build');
const port = Number(process.env.PORT || 4317);
await mkdir(output, {recursive: true});
await writeFile(path.join(output, 'index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>App design system</title><link rel="stylesheet" href="/main.css"></head><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>');
const ctx = await context({
  absWorkingDir: kit, entryPoints: {main: 'design/main.tsx'}, outdir: output,
  alias: {'@hydra/app-kit/css': path.join(kit, 'ui/css/index.ts')},
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', sourcemap: true, logLevel: 'info',
  plugins: [{name: 'solid', setup(builder) {
    builder.onLoad({filter: /\.tsx$/}, async ({path: filename}) => {
      const ts = await transform(await readFile(filename, 'utf8'), {loader: 'tsx', jsx: 'preserve'});
      const js = await transformAsync(ts.code, {filename, presets: [[solid, {generate: 'dom'}]], configFile: false, babelrc: false});
      return {contents: js.code, loader: 'js'};
    });
    // css() styles in the demos, as an app build extracts them.
    builder.onEnd(async result => {
      if (!result.errors.length) await appendFile(path.join(output, 'main.css'), await generateAppCss(kit, {kitDirectory: kit, include: ['design/**/*.tsx']}));
    });
  }}],
});
await ctx.rebuild();
if (buildOnly) {await ctx.dispose(); console.log('Design sandbox built:', output);}
else {
  await ctx.watch();
  const {hosts, port: bound} = await ctx.serve({servedir: output, port});
  console.log(`Design sandbox: http://${hosts[0] ?? '127.0.0.1'}:${bound}/`);
}
