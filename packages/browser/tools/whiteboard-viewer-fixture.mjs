import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {build, transform} from 'esbuild';
import {transformAsync} from '@babel/core';
import solid from 'babel-preset-solid';
import {repoRoot} from './paths.mjs';

// Exercise the publication renderer as an ordinary website, without shell APIs,
// a repository or write callbacks. Only the exported document crosses the boundary.
export async function viewerFixture(entry = 'packages/whiteboard/tests/viewer.tsx') {
  const result = await build({entryPoints: [path.join(repoRoot, entry)],
    bundle: true, write: false, format: 'esm', platform: 'browser', target: 'chrome140', conditions: ['browser'],
    plugins: [{name: 'solid', setup(builder) {
      // The PDF reader's isolated runtime is bundled by tools/ui.mjs; the published viewer shows no PDFs here.
      builder.onResolve({filter: /^hydra:pdf-runtime$/}, () => ({path: 'pdf-runtime', namespace: 'hydra-pdf-stub'}));
      builder.onLoad({filter: /.*/, namespace: 'hydra-pdf-stub'}, () => ({contents: "export const runtime = ''; export const worker = '';", loader: 'js'}));
      builder.onLoad({filter: /\.tsx$/}, async ({path: filename}) => {
        const stripped = await transform(await readFile(filename, 'utf8'), {loader: 'tsx', jsx: 'preserve'});
        const jsx = await transformAsync(stripped.code, {filename, presets: [[solid, {generate: 'dom'}]], configFile: false, babelrc: false});
        return {contents: jsx.code, loader: 'js'};
      });
    }}]});
  const css = await readFile(path.join(repoRoot, 'packages/whiteboard/src/styles.css'), 'utf8');
  let board;
  const server = http.createServer((request, response) => {
    const routes = {
      '/': ['text/html', '<!doctype html><title>Published whiteboard</title><link rel="stylesheet" href="/viewer.css"><style>body{margin:0}#viewer{height:100vh}</style><div id="viewer"></div><script type="module" src="/viewer.js"></script>'],
      '/viewer.css': ['text/css', css], '/viewer.js': ['text/javascript', result.outputFiles[0].text],
      '/board.json': ['application/json', JSON.stringify(board)],
    };
    const route = routes[request.url];
    response.writeHead(route ? 200 : 404, {'Content-Type': route?.[0] || 'text/plain'});
    response.end(route?.[1] || 'Not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {url: `http://127.0.0.1:${server.address().port}/`, setBoard(value) {board = value;},
    close: () => new Promise(resolve => server.close(resolve))};
}
