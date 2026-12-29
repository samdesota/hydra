import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {claudeQuery, codexRuntime, signInCommand} from './runtimes.mjs';

// Discovery never starts a model turn or returns credentials/account details.
export async function codexModels() {
  const {command, args} = await codexRuntime();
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
      models.push(...page.data.filter(m => !m.hidden).map(m => ({id: m.model, name: m.displayName, default: m.isDefault, ...codexEfforts(m)})));
      cursor = page.nextCursor;
    } while (cursor && models.length < 500);
    return models;
  } finally {clearTimeout(timeout); lines.close(); child.stdin.destroy(); child.kill();}
}
// Reasoning effort levels a model accepts, and the one it uses unless told otherwise.
function codexEfforts(model) {
  const efforts = (model.supportedReasoningEfforts || []).filter(option => option?.reasoningEffort).map(option => ({id: option.reasoningEffort, ...(option.description ? {description: option.description} : {})}));
  return efforts.length ? {efforts, ...(model.defaultReasoningEffort ? {defaultEffort: model.defaultReasoningEffort} : {})} : {};
}
// Claude Code lists aliases (opus, sonnet, default); the model and version they
// resolve to appear only in the description, e.g. "Opus 5.5 · Best for…".
export function claudeModel(info) {
  const {value, displayName, description = ''} = info;
  // Claude reports no default effort; leaving it unset uses Claude Code's own.
  const levels = info.supportsEffort === false ? [] : info.supportedEffortLevels || [];
  const efforts = levels.length ? {efforts: levels.map(id => ({id}))} : {};
  const version = description.split(' · ')[0].trim();
  if (!/\d/.test(version)) return {id: value, name: displayName, ...efforts};
  if (value === 'default') return {id: value, name: `Default (${version})`, ...efforts};
  return {id: value, name: displayName && version.startsWith(displayName) ? version : `${displayName} (${version})`, ...efforts};
}
export async function claudeModels() {
  const query = await claudeQuery();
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
const names = {codex: 'Codex', anthropic: 'Claude', open: 'Ollama'};
// A probe that answers without models is signed out (or, for Ollama, empty);
// one that fails could not be reached.
export async function probeProviders(probes = {codex: codexModels, anthropic: claudeModels, open: ollamaModels}) {
  return Promise.all(Object.entries(probes).map(async ([id, probe]) => {
    try {const models = await probe(); return {id, name: names[id], models, state: models.length ? 'connected' : 'signed-out'};}
    catch {return {id, name: names[id], models: [], state: 'unavailable'};}
  }));
}
export const connectedProviders = results => results.filter(item => item.state === 'connected').map(({state, ...provider}) => provider);
export const discoverProviders = async probes => connectedProviders(await probeProviders(probes));
/** Why each provider is or is not usable, and the command that signs in to it. */
export async function providerStatus(results, command = signInCommand) {
  return Promise.all(results.map(async ({id, name, state}) => {
    const signIn = state === 'connected' ? undefined : await command(id);
    return {id, name, state, ...(signIn ? {signIn} : {})};
  }));
}
