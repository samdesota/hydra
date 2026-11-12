import {execFile} from 'node:child_process';
import {access, realpath} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
const exec = promisify(execFile);
const exists = target => access(target).then(() => true, () => false);

// Run npm's JavaScript entry with Hydra's own Node so native packages are
// built for the ABI that will load them. Packaged runtimes ship npm beside Node.
let located;
export async function findNpm() {
  if (located) return located;
  const near = path.dirname(process.execPath);
  for (const candidate of [process.env.HYDRA_NPM_CLI, path.join(near, 'npm/bin/npm-cli.js'), path.join(near, '../lib/node_modules/npm/bin/npm-cli.js')]) {
    if (candidate && await exists(candidate)) return located = path.resolve(candidate);
  }
  for (const folder of [...(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (!folder) continue;
    const real = await realpath(path.join(folder, 'npm')).catch(() => undefined);
    if (real?.endsWith('npm-cli.js')) return located = real;
    const cli = real && path.join(path.dirname(real), '../lib/node_modules/npm/bin/npm-cli.js');
    if (cli && await exists(cli)) return located = path.resolve(cli);
  }
  throw new Error('npm is unavailable to Hydra. Install Node.js with npm, or set HYDRA_NPM_CLI to npm-cli.js.');
}
export async function npmCommand() {return [process.execPath, await findNpm()];}
export async function runNpm(args, {cwd, signal, timeout = 5 * 60 * 1000}) {
  const [node, cli] = await npmCommand();
  const env = {...process.env, PATH: [path.dirname(node), process.env.PATH].filter(Boolean).join(path.delimiter), npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false'};
  delete env.NODE_OPTIONS; delete env.NODE_TEST_CONTEXT;
  try {return (await exec(node, [cli, ...args], {cwd, env, signal, timeout, maxBuffer: 8 * 1024 * 1024})).stdout;}
  catch (error) {
    const output = String(error.stderr || error.stdout || error.message).trim().split('\n').slice(-30).join('\n');
    throw Object.assign(new Error(`npm ${args[0]} failed:\n${output}`), {output});
  }
}
