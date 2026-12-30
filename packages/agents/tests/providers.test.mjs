import test from 'node:test';
import assert from 'node:assert/strict';
import {createProviderDiscovery, providerStatus, codexModels, claudeModel} from '../server/providers.mjs';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

const settle = () => new Promise(resolve => setImmediate(resolve));
test('discovery excludes disconnected and failed providers, preserving live model IDs', async () => {
  const discover = createProviderDiscovery({probes: {codex: async () => [], anthropic: async () => {throw Error('offline');}, open: async () => [{id:'local:latest',name:'Local'}]}});
  assert.deepEqual(discover(), {providers: [], checking: true});
  await settle();
  assert.deepEqual(discover(), {providers: [{id:'open',name:'Ollama',models:[{id:'local:latest',name:'Local'}]}], checking: false});
});
test('callers share one discovery, reuse its result, and retry unavailable providers sooner', async () => {
  let time = 0, codex = 0, claude = 0, release;
  const discover = createProviderDiscovery({now: () => time, probes: {
    codex: () => {codex++; return new Promise(resolve => {release = resolve;});}, anthropic: async () => {claude++; return [];}}});
  for (let index = 0; index < 15; index++) assert.equal(discover().checking, true);
  await settle();
  assert.deepEqual([codex, claude], [1, 1]);
  release([{id: 'one', name: 'One'}]); await settle();
  assert.deepEqual(discover(), {providers: [{id: 'codex', name: 'Codex', models: [{id: 'one', name: 'One'}]}], checking: false});
  time += 15_000; discover(); await settle();
  assert.deepEqual([codex, claude], [1, 2]);
  time += 5 * 60_000;
  // The last known list stays available while a refresh runs.
  assert.deepEqual([discover().providers.length, discover().checking], [1, true]); await settle();
  assert.equal(codex, 2);
});
test('a forced check replaces a running one, and a stuck provider times out', async () => {
  const releases = [], discover = createProviderDiscovery({timeoutMs: 20, probes: {codex: () => new Promise(resolve => releases.push(resolve))}});
  discover(); await settle(); discover({refresh: true}); await settle();
  assert.equal(releases.length, 2);
  releases[0]([{id: 'stale', name: 'Stale'}]); await settle();
  assert.deepEqual(discover(), {providers: [], checking: true});
  releases[1]([{id: 'new', name: 'New'}]); await settle();
  assert.equal(discover().providers[0].models[0].id, 'new');
  discover({refresh: true}); await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(discover(), {providers: [], checking: false});
});
test('status tells signed-out from unavailable providers, with a sign-in command', async () => {
  let probes = 0;
  const discover = createProviderDiscovery({probes: {codex: async () => {probes++; return [];}, anthropic: async () => {throw Error('offline');}, open: async () => [{id: 'local', name: 'Local'}]}});
  assert.deepEqual(discover.results(), []);
  discover(); await settle();
  assert.deepEqual([discover.results().length, probes], [3, 1]);
  assert.deepEqual(await providerStatus(discover.results(), async id => `${id} login`), [
    {id: 'codex', name: 'Codex', state: 'signed-out', signIn: 'codex login'},
    {id: 'anthropic', name: 'Claude', state: 'unavailable', signIn: 'anthropic login'},
    {id: 'open', name: 'Ollama', state: 'connected'}]);
  assert.deepEqual(await providerStatus([{id: 'open', name: 'Ollama', state: 'unavailable'}], async () => undefined), [{id: 'open', name: 'Ollama', state: 'unavailable'}]);
});
test('Codex discovery reads authenticated models without starting a turn', async t => {
  const directory = await mkdtemp(path.join(tmpdir(),'hydra-models-')), executable=path.join(directory,'codex');
  const previous=process.env.HYDRA_CODEX_BIN;
  t.after(async()=>{if(previous===undefined) delete process.env.HYDRA_CODEX_BIN; else process.env.HYDRA_CODEX_BIN=previous; await rm(directory,{recursive:true,force:true});});
  await writeFile(executable, `#!${process.execPath}
const readline=require('node:readline');
readline.createInterface({input:process.stdin}).on('line',line=>{
  const r=JSON.parse(line);if(!r.id)return;
  if(!['initialize','account/read','model/list'].includes(r.method))process.exit(1);
  const result=r.method==='account/read'?{account:{type:'apiKey'}}:r.method==='model/list'?{data:[{model:'available',displayName:'Available',isDefault:true},{model:'reasoning',displayName:'Reasoning',isDefault:false,supportedReasoningEfforts:[{reasoningEffort:'low',description:'Fast'},{reasoningEffort:'high',description:''}],defaultReasoningEffort:'low'},{model:'hidden',hidden:true}],nextCursor:null}:{};
  process.stdout.write(JSON.stringify({id:r.id,result})+'\\n');
});`, {mode:0o755});
  process.env.HYDRA_CODEX_BIN=executable;
  assert.deepEqual(await codexModels(), [{id:'available',name:'Available',default:true},
    {id:'reasoning',name:'Reasoning',default:false,efforts:[{id:'low',description:'Fast'},{id:'high'}],defaultEffort:'low'}]);
});

test('Claude model aliases show the model version they resolve to', () => {
  assert.deepEqual(claudeModel({value: 'opus', displayName: 'Opus', description: 'Opus 5.5 · Best for everyday, complex tasks'}), {id: 'opus', name: 'Opus 5.5'});
  assert.deepEqual(claudeModel({value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks'}), {id: 'default', name: 'Default (Opus 5.5)'});
  assert.deepEqual(claudeModel({value: 'custom', displayName: 'Custom', description: 'Your model'}), {id: 'custom', name: 'Custom'});
});
test('Claude models list the effort levels they support', () => {
  assert.deepEqual(claudeModel({value: 'opus', displayName: 'Opus', description: 'Opus 5.5 · Best', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'max']}),
    {id: 'opus', name: 'Opus 5.5', efforts: [{id: 'low'}, {id: 'high'}, {id: 'max'}]});
  assert.deepEqual(claudeModel({value: 'haiku', displayName: 'Haiku', description: 'Haiku 5.5 · Fast', supportsEffort: false, supportedEffortLevels: ['low']}), {id: 'haiku', name: 'Haiku 5.5'});
});
