import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, rm, mkdir, writeFile, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {WebSocket} from 'ws';
import {z} from 'zod';
import {hydb} from '@438d/hydb';
import {openNodeStorage} from '@438d/hydb/node';
import {openStore} from '../server/store.mjs';
import {createSessionService} from '../server/sessions.mjs';
import {createFactoryServer} from '../server/http.mjs';
import {taskQuery, sessionQuery, tasks, counters} from '../src/model.ts';
const fields = {title: 'Plan a sidebar change', description: 'Investigate relevant code and propose a plan.', criteria: '', verification: '', repository: '/tmp/not-trusted', status: 'todo', priority: 'none', labels: []};
const exec = promisify(execFile);
async function repositoryAt(directory) {
  const repository=path.join(directory,'repo'); await mkdir(repository);
  await exec('git',['init',repository]);
  await writeFile(path.join(repository,'source.txt'),'original');
  await exec('git',['-C',repository,'add','.']);
  await exec('git',['-C',repository,'-c','user.name=Test','-c','user.email=test@example.com','commit','-m','Initial']);
  return repository;
}
async function fixture(t, launch) {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-sessions-'));
  const repository = await repositoryAt(directory);
  const store = await openStore(directory);
  const service = await createSessionService(store, directory, {launch, repository});
  t.after(async () => {await service.close(); await store.close(); await rm(directory, {recursive:true, force:true});});
  const taskId = crypto.randomUUID();
  await store.session.dispatch('createTask', {...fields, id:taskId});
  return {directory, repository, store, service, taskId};
}
function fake() {
  const launches = [];
  return {launches, launch(bin, args, options) {
    let data, exit;
    const pty = {onData(fn) {data=fn;}, onExit(fn) {exit=fn;}, write(value) {data(value);}, resize(cols, rows) {pty.size=[cols,rows];}, kill() {exit({exitCode:0});}, emit(value) {data(value);}};
    launches.push({bin,args,options,pty}); return pty;
  }};
}
async function eventually(fn) {for (let i=0;i<100;i++) {if(await fn()) return; await new Promise(r=>setTimeout(r,10));} throw new Error('State did not settle');}
test('start is idempotent, snapshots task, moves to planning, supports multiple sessions and retains output', async t => {
  const runtime=fake(); const {store,service,taskId}=await fixture(t,runtime.launch);
  const input={id:crypto.randomUUID(),taskId,revision:1};
  const [one,two]=await Promise.all([service.start(input),service.start(input)]);
  assert.equal(one.id,two.id); assert.equal(runtime.launches.length,1);
  assert.equal(one.state,'running'); assert.equal(one.snapshot.description,fields.description);
  assert.equal((await store.session.fetch(taskQuery))[0].status,'planning');
  assert.ok(runtime.launches[0].args.includes('read-only'));
  assert.ok(runtime.launches[0].args.at(-1).includes(fields.description));
  assert.notEqual(runtime.launches[0].options.cwd,fields.repository);
  runtime.launches[0].pty.emit('First plan\r\n');
  const messages=[]; const detach=await service.attach(one.id,m=>messages.push(m));
  assert.equal(messages[0].data,'First plan\r\n');
  service.input(one.id,'Follow up'); assert.equal(messages[1].data,'Follow up');
  service.resize(one.id,120,40); assert.deepEqual(runtime.launches[0].pty.size,[120,40]);
  detach();
  const second=await service.start({id:crypto.randomUUID(),taskId,revision:2});
  assert.notEqual(one.id,second.id);
  await service.stop(one.id);
  await eventually(async()=> (await store.session.fetch(sessionQuery))[0].state==='stopped');
  assert.equal((await store.session.fetch(sessionQuery))[1].state,'running');
  assert.equal((await store.session.fetch(taskQuery))[0].status,'planning');
});
test('launch failures and stale task revisions are recorded without false running state', async t => {
  const {store,service,taskId}=await fixture(t,()=>{throw new Error('binary missing');});
  await assert.rejects(service.start({id:crypto.randomUUID(),taskId,revision:99}),/changed/);
  const row=await service.start({id:crypto.randomUUID(),taskId,revision:1});
  assert.equal(row.state,'failed'); assert.match(row.error,/binary missing/);
  assert.equal((await store.session.fetch(taskQuery))[0].status,'todo');
});
test('a legacy database upgrades without losing tasks; restart reconciles interrupted sessions', async t => {
  const directory=await mkdtemp(path.join(tmpdir(),'factory-migration-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const schema=hydb.schema({tasks,counters});
  const old=await hydb.database({schema,storage:await openNodeStorage({schema,directory})});
  const id=crypto.randomUUID(), principal=z.object({scope:z.literal('local')});
  await old.transact({principalSchema:principal,principal:{scope:'local'},defaultPolicy:[hydb.writePolicy(principal).allowAll(tasks),hydb.writePolicy(principal).allowAll(counters)]},async tx=>{
    await tx.insert(tasks,{...fields,id,number:1,archived:false,revision:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    await tx.insert(counters,{id:'task',value:1});
  });
  await old.close();
  let store=await openStore(directory);
  assert.equal((await store.session.fetch(taskQuery))[0].title,fields.title);
  const repository=await repositoryAt(directory);
  const runtime=fake(); let service=await createSessionService(store,directory,{launch:runtime.launch, repository});
  const session=await service.start({id:crypto.randomUUID(),taskId:id,revision:1});
  runtime.launches[0].pty.emit('Saved plan');
  // Simulate process loss while persisted state still says running.
  await new Promise(r=>setTimeout(r,30)); await store.close();
  store=await openStore(directory); service=await createSessionService(store,directory,{launch:runtime.launch, repository});
  assert.equal((await store.session.fetch(taskQuery))[0].title,fields.title);
  assert.equal((await store.session.fetch(sessionQuery))[0].state,'stopped');
  const output=[]; (await service.attach(session.id,m=>output.push(m)))();
  assert.equal(output[0].data,'Saved plan');
  await service.close(); await store.close();
});
test('terminal sockets require both local origin and token, reconnect to the same session', async t => {
  const runtime=fake(); const {store,service,taskId}=await fixture(t,runtime.launch);
  const server=createFactoryServer(store,{sessionService:service});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{server.disconnectTerminals(); server.closeAllConnections(); await new Promise(r=>server.close(r));});
  const base=`http://127.0.0.1:${server.address().port}`;
  const {token}=await (await fetch(base+'/api/config')).json();
  assert.equal((await fetch(base+'/api/sessions',{method:'POST',body:'{}'})).status,401);
  const row=await service.start({id:crypto.randomUUID(),taskId,revision:1});
  runtime.launches[0].pty.emit('Ready');
  const url=base.replace('http:','ws:')+`/api/sessions/${row.id}/terminal`;
  await new Promise(resolve=>{const ws=new WebSocket(url,{origin:'https://evil.example'});ws.on('unexpected-response',(_,res)=>{assert.equal(res.statusCode,403);ws.terminate();resolve();});ws.on('error',()=>{});});
  await new Promise(resolve=>{const ws=new WebSocket(url,{origin:base});ws.on('open',()=>ws.send(JSON.stringify({type:'auth',token:'bad'})));ws.on('close',code=>{assert.equal(code,1008);resolve();});});
  for(let i=0;i<2;i++) await new Promise((resolve,reject)=>{const ws=new WebSocket(url,{origin:base}); ws.on('error',reject);ws.on('open',()=>ws.send(JSON.stringify({type:'auth',token})));ws.once('message',bytes=>{assert.equal(JSON.parse(bytes).data,'Ready');ws.close();});ws.on('close',resolve);});
  assert.equal(runtime.launches.length,1);
});

test('each session uses an isolated worktree containing current source changes', async t => {
  const runtime=fake(); const {store,service,taskId,repository}=await fixture(t,runtime.launch);
  await writeFile(path.join(repository,'source.txt'),'staged');
  await exec('git',['-C',repository,'add','source.txt']);
  await writeFile(path.join(repository,'source.txt'),'working copy');
  await writeFile(path.join(repository,'new.txt'),'untracked source');
  const before=(await exec('git',['-C',repository,'status','--porcelain'])).stdout;
  const first=await service.start({id:crypto.randomUUID(),taskId,revision:1});
  assert.equal(first.state,'running');
  assert.equal(runtime.launches[0].options.cwd,first.snapshot.worktree);
  assert.equal(runtime.launches[0].args[1],first.snapshot.worktree);
  assert.equal(await readFile(path.join(first.snapshot.worktree,'source.txt'),'utf8'),'working copy');
  assert.equal(await readFile(path.join(first.snapshot.worktree,'new.txt'),'utf8'),'untracked source');
  assert.equal((await exec('git',['-C',first.snapshot.worktree,'branch','--show-current'])).stdout.trim(),first.snapshot.branch);
  await writeFile(path.join(first.snapshot.worktree,'source.txt'),'isolated change');
  assert.equal(await readFile(path.join(repository,'source.txt'),'utf8'),'working copy');
  assert.equal((await exec('git',['-C',repository,'show',':source.txt'])).stdout,'staged');
  assert.equal((await exec('git',['-C',repository,'status','--porcelain'])).stdout,before);
  const second=await service.start({id:crypto.randomUUID(),taskId,revision:2});
  assert.notEqual(second.snapshot.worktree,first.snapshot.worktree);
  assert.equal(await readFile(path.join(second.snapshot.worktree,'source.txt'),'utf8'),'working copy');
  await service.close();
  assert.equal((await store.session.fetch(sessionQuery))[0].snapshot.worktree,first.snapshot.worktree);
});
