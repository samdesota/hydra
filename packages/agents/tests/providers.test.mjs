import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverProviders, codexModels, claudeModel} from '../server/providers.mjs';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('discovery excludes disconnected and failed providers, preserving live model IDs', async () => {
  const providers = await discoverProviders({codex: async () => [], anthropic: async () => {throw Error('offline');}, open: async () => [{id:'local:latest',name:'Local'}]});
  assert.deepEqual(providers, [{id:'open',name:'Ollama',models:[{id:'local:latest',name:'Local'}]}]);
  assert.deepEqual(await discoverProviders({codex: async () => []}), []);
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
  const result=r.method==='account/read'?{account:{type:'apiKey'}}:r.method==='model/list'?{data:[{model:'available',displayName:'Available',isDefault:true},{model:'hidden',hidden:true}],nextCursor:null}:{};
  process.stdout.write(JSON.stringify({id:r.id,result})+'\\n');
});`, {mode:0o755});
  process.env.HYDRA_CODEX_BIN=executable;
  assert.deepEqual(await codexModels(), [{id:'available',name:'Available',default:true}]);
});

test('Claude model aliases show the model version they resolve to', () => {
  assert.deepEqual(claudeModel({value: 'opus', displayName: 'Opus', description: 'Opus 5.5 · Best for everyday, complex tasks'}), {id: 'opus', name: 'Opus 5.5'});
  assert.deepEqual(claudeModel({value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks'}), {id: 'default', name: 'Default (Opus 5.5)'});
  assert.deepEqual(claudeModel({value: 'custom', displayName: 'Custom', description: 'Your model'}), {id: 'custom', name: 'Custom'});
});
