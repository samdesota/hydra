import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);

// Discovery never starts a model turn or returns credentials/account details.
export async function codexModels() {
  const command = process.env.HYDRA_CODEX_BIN || process.execPath;
  const args = process.env.HYDRA_CODEX_BIN ? [] : [require.resolve('@openai/codex/bin/codex.js')];
  const child = spawn(command, [...args, 'app-server'], {stdio: ['pipe', 'pipe', 'ignore']});
  const lines = readline.createInterface({input: child.stdout}), pending = new Map();
  let next = 0;
  const fail = () => {for (const item of pending.values()) item.reject(new Error('Codex discovery unavailable')); pending.clear();};
  child.on('error', fail); child.on('exit', fail); child.stdin.on('error', fail);
  lines.on('line', line => {
    try {const message = JSON.parse(line), item = pending.get(message.id);
      if (item) {pending.delete(message.id); message.error ? item.reject(new Error('Codex discovery failed')) : item.resolve(message.result);}
    } catch {}
  });
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++next; pending.set(id, {resolve, reject}); child.stdin.write(JSON.stringify({id, method, params}) + '\n');
  });
  const timeout = setTimeout(() => {fail(); child.kill('SIGKILL');}, 8000);
  try {
    await request('initialize', {clientInfo: {name: 'hydra', version: '0.0.0'}, capabilities: null});
    child.stdin.write(JSON.stringify({method: 'initialized'}) + '\n');
    const {account} = await request('account/read', {refreshToken: false});
    if (!account) return [];
    const models = []; let cursor = null;
    do {
      const page = await request('model/list', {cursor, limit: 100, includeHidden: false});
      models.push(...page.data.filter(m => !m.hidden).map(m => ({id: m.model, name: m.displayName, default: m.isDefault})));
      cursor = page.nextCursor;
    } while (cursor && models.length < 500);
    return models;
  } finally {clearTimeout(timeout); lines.close(); child.stdin.destroy(); child.kill();}
}
// Claude Code lists aliases (opus, sonnet, default); the model and version they
// resolve to appear only in the description, e.g. "Opus 5.5 · Best for…".
export function claudeModel({value, displayName, description = ''}) {
  const version = description.split(' · ')[0].trim();
  if (!/\d/.test(version)) return {id: value, name: displayName};
  if (value === 'default') return {id: value, name: `Default (${version})`};
  return {id: value, name: displayName && version.startsWith(displayName) ? version : `${displayName} (${version})`};
}
export async function claudeModels() {
  const {query} = await import('@anthropic-ai/claude-agent-sdk');
  const abortController = new AbortController();
  // An open, empty input stream permits control requests without a user turn.
  let release;
  const prompt = (async function* () {await new Promise(resolve => {release = resolve;});})();
  const session = query({prompt, options: {abortController, tools: [], settingSources: [], persistSession: false}});
  const timeout = setTimeout(() => abortController.abort(), 8000);
  try {
    const account = await session.accountInfo();
    const hasSource = value => value && value !== 'none';
    if (!account.email && !hasSource(account.tokenSource) && !hasSource(account.apiKeySource)) return [];
    return (await session.supportedModels()).map(claudeModel);
  } finally {clearTimeout(timeout); release?.(); session.close(); abortController.abort();}
}
export async function ollamaModels() {
  const response = await fetch(new URL('/api/tags', process.env.HYDRA_OLLAMA_URL || 'http://127.0.0.1:11434'), {signal: AbortSignal.timeout(2000)});
  if (!response.ok) throw new Error('Ollama unavailable');
  return (await response.json()).models.map(m => ({id: m.name, name: m.name}));
}
export async function discoverProviders(probes = {codex: codexModels, anthropic: claudeModels, open: ollamaModels}) {
  const names = {codex: 'Codex', anthropic: 'Claude', open: 'Ollama'};
  const results = await Promise.all(Object.entries(probes).map(async ([id, probe]) => {
    try {const models = await probe(); return models.length ? {id, name: names[id], models} : null;} catch {return null;}
  }));
  return results.filter(Boolean);
}
