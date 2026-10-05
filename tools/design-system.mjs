// Independent browser sandbox; no Chromium build or native profile required.
import {context, transform} from 'esbuild';
import {transformAsync} from '@babel/core';
import solid from 'babel-preset-solid';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serve = !process.argv.includes('--build');
const output = path.join(root, serve ? '.local/design-system' : '.local/design-system-build');
const html = path.join(root, 'ui/sandbox/index.html');
await mkdir(output, {recursive: true});
const ctx = await context({
  absWorkingDir: root, entryPoints: {'sandbox': 'ui/sandbox/main.tsx'}, outdir: output,
  bundle: true, sourcemap: true, format: 'esm', platform: 'browser', target: 'chrome140',
  conditions: ['browser'], define: {'process.env.NODE_ENV': '"production"'},
  plugins: [{name: 'solid-sandbox', setup(builder) {
    builder.onLoad({filter: /\.tsx$/}, async ({path: filename}) => {
      const stripped = await transform(await readFile(filename, 'utf8'), {loader: 'tsx', jsx: 'preserve', target: 'es2022'});
      const result = await transformAsync(stripped.code, {filename, presets: [[solid, {generate: 'dom'}]], configFile: false, babelrc: false});
      return {contents: result.code, loader: 'js', watchFiles: [html]};
    });
    builder.onEnd(async result => {
      if (result.errors.length) return;
      let document = await readFile(html, 'utf8');
      if (serve) document = document.replace('</body>', '<script type="module" src="/live.js"></script></body>');
      await writeFile(path.join(output, 'index.html'), document);
      if (serve) await writeFile(path.join(output, 'live.js'), "new EventSource('/esbuild').addEventListener('change', () => location.reload());\n");
      console.log(`Design system built: ${output}`);
    });
  }}],
});
await ctx.rebuild();
if (serve) {
  await ctx.watch();
  const server = await ctx.serve({host: '127.0.0.1', port: Number(process.env.HYDRA_DESIGN_PORT || 4173), servedir: output});
  console.log(`Hydra design sandbox: http://127.0.0.1:${server.port}`);
  console.log('Watching shared components and sandbox sources. Ctrl+C to stop.');
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {await ctx.dispose(); process.exit(0);});
} else await ctx.dispose();
