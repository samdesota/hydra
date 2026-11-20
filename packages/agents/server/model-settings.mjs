import {readFile, writeFile, rename, unlink} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';

export const modelProvider = z.enum(['anthropic', 'gemini', 'openrouter']);
export const endpoints = {gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/', openrouter: 'https://openrouter.ai/api/v1/'};
const key = z.string().trim().min(1).max(4096);
const selection = z.object({provider: modelProvider, model: z.string().trim().min(1).max(200)}).strict();
const model = z.object({id: z.string(), name: z.string()});
const keys = z.object({gemini: key.optional(), openrouter: key.optional()}).strict();
// Agent providers (Codex, Claude, Ollama…) are discovered at runtime, so these are not limited to modelProvider.
const agentModel = z.object({provider: z.string().trim().min(1).max(100), model: z.string().trim().min(1).max(200)}).strict();
// `default` absent means "Last used": the model of the most recently started agent.
// `effort` is the reasoning effort last picked in any agent composer; empty uses each model's default.
const agentEffort = z.string().trim().max(40).regex(/^[a-z0-9_-]*$/);
// A pinned default may pin an effort too; absent uses the model's own default.
const agentDefault = agentModel.extend({effort: agentEffort.optional()}).strict();
const agents = z.object({default: agentDefault.optional(), last: agentModel.optional(), effort: agentEffort.optional()}).strict();
const schema = z.object({keys, spelling: selection, apps: selection.optional(), agents: agents.optional(), catalogs: z.object({gemini: z.array(model).optional(), openrouter: z.array(model).optional()}).strict()}).strict();
const legacy = selection.extend({keys});
const names = {anthropic: 'Claude', gemini: 'Google Gemini', openrouter: 'OpenRouter'};
const claudeModels = [{id: 'haiku', name: 'Claude Haiku'}, {id: 'sonnet', name: 'Claude Sonnet'}, {id: 'opus', name: 'Claude Opus'}];
const defaultSpelling = {provider: 'anthropic', model: 'haiku'};
// AppKit apps' "default" model. Apps may also request any connected model.
export const defaultAppsModel = {provider: 'anthropic', model: 'sonnet'};
// Public settings: selections and model catalogs, never keys.
export function publicSettings(value) {
  const apps = value.apps || defaultAppsModel;
  const agentModels = {default: value.agents?.default || null, last: value.agents?.last || null};
  return {spelling: value.spelling, apps, agents: agentModels, connections: Object.entries(names).map(([provider, name]) => {
    const models = provider === 'anthropic' ? [...claudeModels] : [...(value.catalogs[provider] || [])];
    for (const chosen of [value.spelling, apps]) if (chosen.provider === provider && !models.some(m => m.id === chosen.model)) models.unshift({id: chosen.model, name: chosen.model});
    return {provider, name, connected: provider === 'anthropic' || !!value.keys[provider], models};
  })};
}
export function createModelSettings(directory, fetcher = fetch) {
  const file = () => path.join(directory, 'model-settings.json');
  const oldFile = () => path.join(directory, 'spelling-settings.json');
  async function write(value) {
    await writeFile(file() + '.tmp', JSON.stringify(value), {mode: 0o600});
    await rename(file() + '.tmp', file());
  }
  async function read() {
    try {return schema.parse(JSON.parse(await readFile(file(), 'utf8')));}
    catch (error) {if (error.code !== 'ENOENT') throw new Error('Could not read model settings.');}
    try {
      const old = legacy.parse(JSON.parse(await readFile(oldFile(), 'utf8')));
      const catalogs = old.provider !== 'anthropic' && old.keys[old.provider] ? {[old.provider]: [{id: old.model, name: old.model}]} : {};
      const value = {keys: old.keys, spelling: {provider: old.provider, model: old.model}, catalogs};
      await write(value); await unlink(oldFile()).catch(error => {if (error.code !== 'ENOENT') throw error;}); return value;
    } catch (error) {if (error.code === 'ENOENT') return {keys: {}, spelling: defaultSpelling, catalogs: {}}; throw new Error('Could not migrate model settings.');}
  }
  const publicValue = publicSettings;
  async function select(feature, body) {
    const chosen = selection.parse(body), value = await read();
    const connection = publicValue(value).connections.find(c => c.provider === chosen.provider);
    if (!connection.connected || !connection.models.some(m => m.id === chosen.model)) throw new Error('Connect this model in Models first.');
    value[feature] = chosen; await write(value); return publicValue(value);
  }
  return {
    read,
    async get() {return publicValue(await read());},
    selectSpelling: body => select('spelling', body),
    selectApps: body => select('apps', body),
    // null selects "Last used"; a model (and optional effort) pins every new agent to it.
    async selectAgentDefault(body) {
      const chosen = z.object({default: agentDefault.nullable()}).strict().parse(body).default, value = await read();
      if (chosen && !chosen.effort) delete chosen.effort;
      const next = {...value.agents};
      if (chosen) next.default = chosen; else delete next.default;
      value.agents = next; await write(value); return publicValue(value);
    },
    // Called only when an agent session is started, never for later model changes or prompts.
    async rememberAgentModel(body) {
      const chosen = agentModel.parse(body), value = await read();
      value.agents = {...value.agents, last: chosen}; await write(value);
    },
    // The launcher, new agents and conversations share one remembered effort.
    async agentEffort() {return (await read()).agents?.effort || '';},
    async rememberAgentEffort(body) {
      const {effort} = z.object({effort: agentEffort}).strict().parse(body), value = await read();
      const next = {...value.agents};
      if (effort) next.effort = effort; else delete next.effort;
      value.agents = next; await write(value); return effort;
    },
    async connection(body) {
      const change = z.object({provider: z.enum(['gemini', 'openrouter']), action: z.enum(['connect', 'refresh', 'disconnect']), apiKey: key.optional()}).strict().parse(body);
      const value = await read();
      if (change.action === 'disconnect') {
        delete value.keys[change.provider]; delete value.catalogs[change.provider];
        if (value.spelling.provider === change.provider) value.spelling = defaultSpelling;
        if (value.apps?.provider === change.provider) delete value.apps;
      } else {
        const apiKey = change.apiKey || value.keys[change.provider];
        if (!apiKey) throw new Error('Enter an API key to connect.');
        const response = await fetcher(new URL('models', endpoints[change.provider]), {headers: {Authorization: `Bearer ${apiKey}`}, signal: AbortSignal.timeout(8000)});
        if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'API key was rejected. Check the key and try again.' : 'Could not connect. Try again.');
        const result = await response.json();
        const models = (result.data || []).filter(m => typeof m.id === 'string' && !/embed|imagen|tts|whisper|audio|veo/i.test(m.id) && (!m.architecture?.output_modalities || m.architecture.output_modalities.includes('text')))
          .map(m => ({id: m.id, name: typeof m.name === 'string' ? m.name : m.id}));
        if (!models.length) throw new Error('No text models available for this connection.');
        value.keys[change.provider] = apiKey; value.catalogs[change.provider] = models;
      }
      await write(value); return publicValue(value);
    },
  };
}
