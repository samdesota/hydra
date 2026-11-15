import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createActionService} from '../server/actions.mjs';
import {runQuery} from '../src/model.ts';
import {openStore} from '../server/store.mjs';
import {createFactoryServer} from '../server/http.mjs';
async function fixture(t) {
  const repository = await mkdtemp(path.join(tmpdir(), 'factory-actions-')), worktree = path.join(repository, 'task');
  await mkdir(worktree);
  const id = crypto.randomUUID(), sessionId = crypto.randomUUID(), taskId = crypto.randomUUID();
  const runs = [{id, sessionId, taskId}];
  const store = {database: {fetch: async q => q === runQuery ? runs : [{id: sessionId, snapshot: {worktree}}]}};
  const service = createActionService(store, {repository});
  t.after(async () => {await service.close(); await rm(repository, {recursive:true, force:true});});
  const configure = actions => writeFile(path.join(repository, 'factory.json'), JSON.stringify({actions, futureSetting: true}));
  return {repository, worktree, service, id, runs, configure};
}
async function until(fn) {for (let i = 0; i < 100; i++) {const v = await fn(); if(v) return v; await new Promise(r=>setTimeout(r,20));} throw new Error('Action did not settle');}
test('configured actions run in task worktrees, retain output and exit codes, and reject duplicates', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.service.list(f.id), []);
  await writeFile(path.join(f.repository, 'factory.json'), '{"futureSetting":true}');
  assert.deepEqual(await f.service.list(f.id), []);
  await f.configure([{id:'probe',label:'Probe',command:[process.execPath,'-e', 'console.log(process.cwd());console.log(process.argv[1]);setTimeout(()=>process.exit(7),100)', '{repo}']}]);
  const starts = await Promise.allSettled([f.service.start(f.id,'probe'), f.service.start(f.id,'probe')]);
  assert.equal(starts.filter(r=>r.status==='fulfilled').length,1);
  const row = await until(async () => {const [r]=await f.service.list(f.id);return r.state==='failed' && r;});
  assert.equal(row.exitCode,7); assert.ok(row.output.includes(f.worktree)); assert.ok(row.output.includes(f.repository));
  await assert.rejects(f.service.start(f.id,'unconfigured'), /not configured/);
  f.runs.push({...f.runs[0],id:crypto.randomUUID()});
  await assert.rejects(f.service.start(f.id,'probe'), /latest/);
});
test('stop and shutdown terminate actions; removed configuration retains running controls', async t => {
  const f=await fixture(t);
  await f.configure([{id:'server',label:'Server',command:[process.execPath,'-e','console.log("ready");setInterval(()=>{},1000)']}]);
  await f.service.start(f.id,'server');
  await until(async()=> (await f.service.list(f.id))[0].output.includes('ready'));
  await f.configure([]);
  assert.equal((await f.service.list(f.id))[0].state,'running');
  await f.service.stop(f.id,'server'); assert.equal((await f.service.list(f.id))[0].state,'stopped');
  await f.configure([{id:'server',label:'Server',command:[process.execPath,'-e','setInterval(()=>{},1000)']}]);
  await f.service.start(f.id,'server'); await f.service.close();
  assert.equal((await f.service.list(f.id))[0].state,'stopped');
});
test('actions settle when they exit even if a detached descendant keeps their output open', async t => {
  const f = await fixture(t), pidFile = path.join(f.worktree, 'helper.pid');
  // Mirrors Chromium's crashpad handler: a setsid'd helper inherits stdio and outlives the app.
  const helper = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 30000)`;
  const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(helper)}], {detached: true, stdio: 'inherit'}).unref(); console.log('launched'); setTimeout(() => process.exit(0), 200)`;
  t.after(async () => {try {process.kill(Number(await readFile(pidFile, 'utf8')));} catch {}});
  await f.configure([{id: 'app', label: 'App', command: [process.execPath, '-e', parent]}]);
  await f.service.start(f.id, 'app');
  const row = await until(async () => {const [r] = await f.service.list(f.id); return r.state !== 'running' && r;});
  assert.equal(row.state, 'finished'); assert.ok(row.output.includes('launched'));
  process.kill(Number(await readFile(pidFile, 'utf8')), 0); // the helper really is still holding the pipe
  await f.service.stop(f.id, 'app'); // stopping an exited action returns immediately
  assert.equal((await f.service.list(f.id))[0].state, 'finished');
});
test('action config rejects escaping cwd, duplicate IDs and malformed JSON', async t => {
  const f=await fixture(t);
  await symlink(f.repository,path.join(f.worktree,'outside'));
  for(const cwd of ['..','outside']) {
    await f.configure([{id:'test',label:'Test',command:[process.execPath,'--version'],cwd}]);
    await assert.rejects(f.service.start(f.id,'test'),/inside/);
  }
  const a={id:'test',label:'Test',command:[process.execPath,'--version']};
  await f.configure([a,a]); await assert.rejects(f.service.list(f.id),/unique/);
  await writeFile(path.join(f.repository,'factory.json'),'{'); await assert.rejects(f.service.list(f.id));
});
test('action HTTP endpoints require authentication and reject foreign origins', async t => {
  const f=await fixture(t), store=await openStore(path.join(f.repository,'db'));
  await f.configure([{id:'test',label:'Test',command:[process.execPath,'--version']}]);
  const server=createFactoryServer(store,{actionService:f.service});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await store.close();});
  const base=`http://127.0.0.1:${server.address().port}`, url=`${base}/api/changes/${f.id}/actions`;
  const {token}=await (await fetch(base+'/api/config')).json();
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url+'/test/start',{method:'POST'})).status,401);
  assert.equal((await fetch(url+'/test/start',{method:'POST',headers:{origin:'https://example.com','x-factory-token':token}})).status,403);
  assert.equal((await fetch(url,{headers:{'x-factory-token':token}})).status,200);
  assert.equal((await fetch(url+'/test/start',{method:'POST',headers:{'x-factory-token':token}})).status,200);
});
