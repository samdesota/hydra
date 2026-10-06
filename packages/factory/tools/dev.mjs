import {context, transform} from 'esbuild';
import {transformAsync} from '@babel/core';
import solid from 'babel-preset-solid';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {packageRoot, output} from '../server/paths.mjs';
const buildOnly = process.argv.includes('--build');
await mkdir(output, {recursive: true});
const ctx = await context({
  absWorkingDir: packageRoot, entryPoints: ['src/main.tsx'], outdir: output,
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', sourcemap: true,
  conditions: ['browser'], define: {'process.env.NODE_ENV': '"production"', 'process.env.HYOS_BOOT_TRACE': '"0"'},
  plugins: [{name: 'solid', setup(builder) {
    builder.onLoad({filter: /\.tsx$/}, async ({path: filename}) => {
      const ts = await transform(await readFile(filename, 'utf8'), {loader: 'tsx', jsx: 'preserve'});
      const js = await transformAsync(ts.code, {filename, presets: [[solid, {generate: 'dom'}]], configFile: false, babelrc: false});
      return {contents: js.code, loader: 'js'};
    });
  }}],
});
await ctx.rebuild();
await writeFile(path.join(output, 'index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Factory · Tasks</title><link rel="stylesheet" href="/main.css"></head><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>');
if (buildOnly) {await ctx.dispose(); console.log('Factory built:', output);}
else {await ctx.watch(); const {start} = await import('../server/start.mjs'); await start(() => ctx.dispose());}
