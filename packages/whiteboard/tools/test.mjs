import {build} from 'esbuild';
import {spawnSync} from 'node:child_process';
const outfile = new URL('../../../.logs/whiteboard.test.mjs', import.meta.url).pathname;
await build({entryPoints: [new URL('../tests/whiteboard.test.ts', import.meta.url).pathname], outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external'});
process.exitCode = spawnSync(process.execPath, ['--test', outfile], {stdio: 'inherit'}).status ?? 1;
