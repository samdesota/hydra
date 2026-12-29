import {build} from 'esbuild';
import {spawnSync} from 'node:child_process';
const outfile = new URL('../../../.logs/whiteboard.test.mjs', import.meta.url).pathname;
await build({stdin: {contents: "import './clipboard.test.ts'; import './whiteboard.test.ts'; import './mindmap.test.ts'; import './markdown.test.ts'; import './markdown-table.test.ts'; import './table-paragraphs.test.ts'; import './storage.test.ts'; import './viewport.test.ts'; import './files.test.ts'; import './trackpad.test.ts'; import './gesture-owner.test.ts'; import './normalized.test.ts'; import './store-history.test.ts'; import './link-card.test.ts'; import './pane-placement.test.ts';", resolveDir: new URL('../tests', import.meta.url).pathname, loader: 'ts'}, outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external'});
process.exitCode = spawnSync(process.execPath, ['--test', outfile], {stdio: 'inherit'}).status ?? 1;
