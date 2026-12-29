import {build} from 'esbuild';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {root, repoRoot} from './paths.mjs';

const outdir = path.join(repoRoot, '.logs/unit-tests');
const entries = ['workspaces', 'snapshot-migrations', 'shortcuts', 'sidebar-collapse', 'agent-page-theme'];
await build({absWorkingDir: root, entryPoints: entries.map(name => `tests/${name}.test.ts`), bundle: true, platform: 'node', format: 'esm', packages: 'external', outdir, outExtension: {'.js': '.mjs'}});
const result = spawnSync(process.execPath, ['--test', ...entries.map(name => path.join(outdir, `${name}.test.mjs`)), path.join(root, 'tests/browser-api.test.mjs')], {stdio: 'inherit'});
process.exitCode = result.status ?? 1;
