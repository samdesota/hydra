import {execFile} from 'node:child_process';
import {readFile, readdir, realpath, stat} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);

// Codex and Claude Code know only the models that existed when they were built.
// Prefer the user's own installation when it is newer than the bundled one, so
// new models arrive with a CLI update instead of a Hydra update. Discovery and
// turns must both resolve here, or Hydra could offer models that cannot run.
const RETRY_MS = 60 * 1000, VERSION_TIMEOUT_MS = 4000;

// Prereleases are ignored: only a plain x.y.z version is returned.
export function parseVersion(text) {
  const match = /(?:^|\s)v?(\d+)\.(\d+)\.(\d+)(?=\s|$)/.exec(text || '');
  return match ? match.slice(1).map(Number) : undefined;
}
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// Apps opened from Finder get a minimal PATH, so also look where the CLIs install.
async function installFolders(env, home) {
  const nvm = path.join(env.NVM_DIR || path.join(home, '.nvm'), 'versions/node');
  const nodes = await readdir(nvm).catch(() => []);
  return [...(env.PATH || '').split(path.delimiter), path.join(home, '.local/bin'), path.join(home, '.claude/local'),
    '/opt/homebrew/bin', '/usr/local/bin', ...nodes.map(name => path.join(nvm, name, 'bin'))].filter(folder => path.isAbsolute(folder));
}

function runVersion({command, args}) {
  return new Promise(resolve => {
    execFile(command, [...args, '--version'], {timeout: VERSION_TIMEOUT_MS, killSignal: 'SIGKILL'}, (error, stdout) => resolve(error ? undefined : parseVersion(stdout)));
  });
}

// `bundled` returns {version, command, args}. The resolved runtime has the same shape.
export function createRuntime({name, override, bundled, extra = [], env = process.env, folders = () => installFolders(env, homedir()), readVersion = runVersion, now = Date.now}) {
  // Versions are cached per file, so an updated CLI is noticed without a restart.
  const versions = new Map();
  async function inspect(file) {
    try {
      const target = await realpath(file), info = await stat(target);
      if (!info.isFile()) return undefined;
      // npm's Codex entry is a Node script; its `env node` shebang needs a PATH.
      const launch = /\.[cm]?js$/.test(target) ? {command: process.execPath, args: [target]} : {command: target, args: []};
      const stamp = `${info.ino}:${info.size}:${info.ctimeMs}`;
      let known = versions.get(target);
      if (!known || known.stamp !== stamp || now() >= known.retry) {
        known = {stamp, retry: Infinity, version: readVersion(launch).then(version => {if (!version) known.retry = now() + RETRY_MS; return version;})};
        versions.set(target, known);
      }
      const version = await known.version;
      return version && {...launch, version};
    } catch {return undefined;}
  }
  const resolve = async () => {
    if (env[override]) return {command: env[override], args: []};
    const base = await bundled();
    const files = new Set([...(await folders()).map(folder => path.join(folder, name)), ...extra]);
    const installed = (await Promise.all([...files].map(inspect))).filter(Boolean);
    // A new major version may break the protocol Hydra was tested with.
    return installed.filter(item => item.version[0] === base.version[0]).reduce((best, item) => compare(item.version, best.version) > 0 ? item : best, base);
  };
  /** Whether the user has this CLI, so its plain name works in a terminal. */
  resolve.installed = async () => (await Promise.all((await folders()).map(folder => inspect(path.join(folder, name))))).some(Boolean);
  return resolve;
}

export const codexRuntime = createRuntime({name: 'codex', override: 'HYDRA_CODEX_BIN',
  extra: ['/Applications/ChatGPT.app/Contents/Resources/codex'],
  async bundled() {
    const {version} = JSON.parse(await readFile(require.resolve('@openai/codex/package.json'), 'utf8'));
    return {version: parseVersion(version), command: process.execPath, args: [require.resolve('@openai/codex/bin/codex.js')]};
  }});

// No command: the Agent SDK starts its own bundled Claude Code.
export const claudeRuntime = createRuntime({name: 'claude', override: 'HYDRA_CLAUDE_BIN',
  async bundled() {
    const manifest = path.join(path.dirname(require.resolve('@anthropic-ai/claude-agent-sdk')), 'package.json');
    return {version: parseVersion(JSON.parse(await readFile(manifest, 'utf8')).claudeCodeVersion), args: []};
  }});

// The Agent SDK's `query`, started with the chosen Claude Code.
export async function claudeQuery(resolve = claudeRuntime) {
  const [{query}, {command}] = await Promise.all([import('@anthropic-ai/claude-agent-sdk'), resolve()]);
  return ({prompt, options}) => query({prompt, options: command ? {...options, pathToClaudeCodeExecutable: command} : options});
}

const quote = value => /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
// What to type in a terminal to sign in. Without the user's own CLI, the one
// bundled with Hydra does it, so nothing has to be installed first.
const bundledSignIn = {
  codex: async () => [process.execPath, require.resolve('@openai/codex/bin/codex.js'), 'login'],
  anthropic: async () => [path.join(path.dirname(require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`)), 'claude'), 'auth', 'login'],
};
export async function signInCommand(id, runtimes = {codex: codexRuntime, anthropic: claudeRuntime}) {
  if (!Object.hasOwn(runtimes, id)) return undefined;
  if (await runtimes[id].installed()) return {codex: 'codex login', anthropic: 'claude auth login'}[id];
  return bundledSignIn[id]().then(command => command.map(quote).join(' '), () => undefined);
}
