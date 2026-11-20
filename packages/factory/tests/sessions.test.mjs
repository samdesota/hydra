import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, rm, mkdir, writeFile, readFile, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {WebSocket} from 'ws';
import {z} from 'zod';
import {hydb, id as idColumn, text, integer, json} from '@438d/hydb';
import {openNodeStorage} from '@438d/hydb/node';
import {openStore} from '../server/store.mjs';
import {agentActivity, completedTurn} from '../server/agent-runtime.mjs';
import {sessionActivity, sessionUnread} from '../src/model.ts';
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
  const origin = path.join(directory, 'origin.git');
  await exec('git',['init','--bare',origin]);
  await exec('git',['-C',repository,'remote','add','origin',origin]);
  await exec('git',['-C',repository,'push','origin','HEAD:refs/heads/main']);
  return repository;
}
async function fixture(t, launch, startRuntime = async () => ({args: [], close: async () => {}})) {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-sessions-'));
  const repository = await repositoryAt(directory);
  const store = await openStore(directory);
  const service = await createSessionService(store, directory, {launch, repository, startRuntime});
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
  // The file database moves into LMDB and stays in place for rollback.
  assert.ok((await stat(path.join(directory,'lmdb'))).isDirectory());
  assert.ok((await stat(path.join(directory,'hydb.data'))).isFile());
  const repository=await repositoryAt(directory);
  const runtime=fake(); let service=await createSessionService(store,directory,{launch:runtime.launch, repository, startRuntime:async()=>({args:[],close:async()=>{}})});
  const session=await service.start({id:crypto.randomUUID(),taskId:id,revision:1});
  runtime.launches[0].pty.emit('Saved plan');
  // Simulate process loss while persisted state still says running.
  await new Promise(r=>setTimeout(r,30)); await store.close();
  store=await openStore(directory); service=await createSessionService(store,directory,{launch:runtime.launch, repository, startRuntime:async()=>({args:[],close:async()=>{}})});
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
  for(let i=0;i<2;i++) await new Promise((resolve,reject)=>{const ws=new WebSocket(url,{origin:base}); ws.on('error',reject);ws.on('open',()=>ws.send(JSON.stringify({type:'auth',token})));ws.on('message',bytes=>{const message=JSON.parse(bytes);if(message.type==='history'){assert.match(message.snapshot,/Ready/);ws.close();}});ws.on('close',resolve);});
  assert.equal(runtime.launches.length,1);
});

test('each session fetches latest origin main and excludes local commits, index and untracked changes', async t => {
  const runtime=fake(); const {store,service,taskId,repository}=await fixture(t,runtime.launch);
  const upstream=path.join(path.dirname(repository),'upstream');
  await exec('git',['clone','--branch','main',path.join(path.dirname(repository),'origin.git'),upstream]);
  const advance = async content => {
    await writeFile(path.join(upstream,'source.txt'),content);
    await exec('git',['-C',upstream,'-c','user.name=Test','-c','user.email=test@example.com','commit','-am','Remote update']);
    await exec('git',['-C',upstream,'push','origin','main']);
    return (await exec('git',['-C',upstream,'rev-parse','HEAD'])).stdout.trim();
  };
  const latest = await advance('remote update');
  await writeFile(path.join(repository,'local-only.txt'),'local commit');
  await exec('git',['-C',repository,'add','.']);
  await exec('git',['-C',repository,'-c','user.name=Test','-c','user.email=test@example.com','commit','-m','Local only']);
  await writeFile(path.join(repository,'source.txt'),'staged');
  await exec('git',['-C',repository,'add','source.txt']);
  await writeFile(path.join(repository,'source.txt'),'working copy');
  await writeFile(path.join(repository,'new.txt'),'untracked source');
  const before=(await exec('git',['-C',repository,'status','--porcelain'])).stdout;
  const first=await service.start({id:crypto.randomUUID(),taskId,revision:1});
  assert.equal(first.state,'running');
  assert.equal(runtime.launches[0].options.cwd,first.snapshot.worktree);
  assert.equal(runtime.launches[0].args[1],first.snapshot.worktree);
  assert.equal(first.snapshot.baseCommit,latest);
  assert.equal(await readFile(path.join(first.snapshot.worktree,'source.txt'),'utf8'),'remote update');
  assert.equal((await exec('git',['-C',first.snapshot.worktree,'status','--porcelain'])).stdout,'');
  await assert.rejects(readFile(path.join(first.snapshot.worktree,'local-only.txt')), {code:'ENOENT'});
  await assert.rejects(readFile(path.join(first.snapshot.worktree,'new.txt')), {code:'ENOENT'});
  assert.equal((await exec('git',['-C',first.snapshot.worktree,'branch','--show-current'])).stdout.trim(),first.snapshot.branch);
  await writeFile(path.join(first.snapshot.worktree,'source.txt'),'isolated change');
  assert.equal(await readFile(path.join(repository,'source.txt'),'utf8'),'working copy');
  assert.equal((await exec('git',['-C',repository,'show',':source.txt'])).stdout,'staged');
  assert.equal((await exec('git',['-C',repository,'status','--porcelain'])).stdout,before);
  const newer = await advance('newer remote update');
  const second=await service.start({id:crypto.randomUUID(),taskId,revision:2});
  assert.equal(second.snapshot.baseCommit,newer);
  assert.notEqual(second.snapshot.worktree,first.snapshot.worktree);
  assert.equal(await readFile(path.join(second.snapshot.worktree,'source.txt'),'utf8'),'newer remote update');
  await service.close();
  assert.equal((await store.session.fetch(sessionQuery))[0].snapshot.worktree,first.snapshot.worktree);
});

test('failed fetch never launches a session from cached origin main or local HEAD', async t => {
  const runtime=fake(); const {service,taskId,repository}=await fixture(t,runtime.launch);
  await exec('git',['-C',repository,'remote','set-url','origin',path.join(repository,'missing.git')]);
  const failed=await service.start({id:crypto.randomUUID(),taskId,revision:1});
  assert.equal(failed.state,'failed');
  assert.match(failed.error,/fetch/);
  assert.equal(runtime.launches.length,0);
  assert.doesNotMatch((await exec('git',['-C',repository,'branch','--list'])).stdout,/codex\/factory/);
});

test('agent activity follows turns independently of terminal output and process lifetime', async t => {
  const runtime = fake(); const observers = []; let closed = 0;
  const {store, service, taskId} = await fixture(t, runtime.launch, async (bin, cwd, notify) => {
    observers.push(notify); return {args: ['--remote', 'ws://127.0.0.1:12345'], close: async () => {closed++;}};
  });
  const one = await service.start({id: crypto.randomUUID(), taskId, revision: 1});
  const two = await service.start({id: crypto.randomUUID(), taskId, revision: 2});
  const row = async id => (await store.session.fetch(sessionQuery)).find(row => row.id === id);
  assert.equal(sessionActivity(await row(one.id)), 'unknown');
  assert.ok(runtime.launches[0].args.includes('--remote'));
  for (const activity of ['working', 'idle', 'working', 'waiting', 'unknown', 'idle']) {
    observers[0](activity);
    await eventually(async () => (await row(one.id)).activity === activity);
    assert.equal((await row(one.id)).state, 'running');
    assert.equal(sessionActivity(await row(one.id)), activity);
    assert.equal(sessionActivity(await row(two.id)), 'unknown');
  }
  runtime.launches[0].pty.emit('Background terminal redraw');
  assert.equal(sessionActivity(await row(one.id)), 'idle');
  await service.stop(one.id);
  await eventually(async () => (await row(one.id)).state === 'stopped');
  observers[0]('working'); // Late activity must not revive a terminated session.
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sessionActivity(await row(one.id)), 'stopped');
  assert.equal(closed, 1);
  await service.close(); assert.equal(closed, 2);
});

test('Codex runtime status distinguishes work, approvals, input, idle, and unavailable', () => {
  assert.equal(agentActivity({type: 'active', activeFlags: []}), 'working');
  for (const flag of ['waitingOnApproval', 'waitingOnUserInput']) assert.equal(agentActivity({type: 'active', activeFlags: [flag]}), 'waiting');
  assert.equal(agentActivity({type: 'idle'}), 'idle');
  assert.equal(agentActivity({type: 'systemError'}), 'failed');
  assert.equal(agentActivity({type: 'notLoaded'}), 'unknown');
  assert.equal(agentActivity(null), 'unknown');
});

test('existing session records migrate with history and worktree metadata intact', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-activity-migration-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const oldSessions = hydb.table('sessions', {
    id: idColumn().primaryKey(), taskId: text().notNull(), kind: text().notNull(),
    state: text().notNull(), snapshot: json().notNull(),
    createdAt: text().notNull(), updatedAt: text().notNull(), endedAt: text().notNull(),
    exitCode: integer().notNull(), error: text().notNull(),
  });
  const schema = hydb.schema({tasks, counters, sessions: oldSessions});
  const db = await hydb.database({schema, storage: await openNodeStorage({schema, directory})});
  const principal = z.object({scope: z.literal('local')});
  const record = {id: crypto.randomUUID(), taskId: crypto.randomUUID(), kind: 'plan', state: 'stopped', snapshot: {title: 'Preserve me', description: 'A plan', revision: 1, worktree: '/retained/worktree'}, createdAt: '2026-10-06', updatedAt: '2026-10-06', endedAt: '2026-10-06', exitCode: 0, error: ''};
  await db.transact({principalSchema: principal, principal: {scope: 'local'}, defaultPolicy: [hydb.writePolicy(principal).allowAll(oldSessions), hydb.writePolicy(principal).allowAll(tasks), hydb.writePolicy(principal).allowAll(counters)]}, tx => tx.insert(oldSessions, record));
  await db.close();
  const store = await openStore(directory);
  try {
    const [row] = await store.session.fetch(sessionQuery);
    assert.deepEqual(row, {...record, activity: null, completedTurn: null, readTurn: null});
    assert.equal(sessionActivity(row), 'stopped');
  } finally {await store.close();}
});


test('completed turns become unread per session; repeated polls and stale acknowledgements are safe', async t => {
  const runtime = fake(), completions = [], observers = [];
  const {store, service, taskId} = await fixture(t, runtime.launch, async (bin, cwd, activity, implement, completed) => {
    observers.push(activity); completions.push(completed); return {args: [], close: async () => {}};
  });
  const first = await service.start({id: crypto.randomUUID(), taskId, revision: 1});
  const second = await service.start({id: crypto.randomUUID(), taskId, revision: 2});
  const row = async id => (await store.session.fetch(sessionQuery)).find(row => row.id === id);
  observers[0]('idle');
  await eventually(async () => (await row(first.id)).activity === 'idle');
  assert.equal(sessionUnread(await row(first.id)), false);
  completions[0]('thread:turn-1');
  await eventually(async () => sessionUnread(await row(first.id)));
  assert.equal(sessionUnread(await row(second.id)), false);
  await store.session.dispatch('markSessionRead', {id: first.id, turnId: 'thread:turn-1'});
  completions[0]('thread:turn-1');
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(sessionUnread(await row(first.id)), false);
  completions[0]('thread:turn-2'); completions[1]('other:turn-1');
  await eventually(async () => (await row(first.id)).completedTurn === 'thread:turn-2' && sessionUnread(await row(second.id)));
  await store.session.dispatch('markSessionRead', {id: first.id, turnId: 'thread:turn-1'});
  assert.equal(sessionUnread(await row(first.id)), true);
  await store.session.dispatch('markSessionRead', {id: first.id, turnId: 'thread:turn-2'});
  assert.equal(sessionUnread(await row(first.id)), false); assert.equal(sessionUnread(await row(second.id)), true);
  await service.stop(first.id); await eventually(async () => (await row(first.id)).state === 'stopped');
  completions[0]('late:turn'); await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal((await row(first.id)).completedTurn, 'thread:turn-2');
});
test('completion detection ignores unfinished, failed and interrupted turns', () => {
  for (const status of ['inProgress', 'failed', 'interrupted']) assert.equal(completedTurn({id: 'thread', turns: [{id: 'turn', status}]}), undefined);
  assert.equal(completedTurn({id: 'thread', turns: []}), undefined);
  assert.equal(completedTurn({id: 'thread', turns: [{id: 'fast-turn', status: 'completed'}]}), 'thread:fast-turn');
});

test('retains terminal history beyond twenty MiB in replay and the session log', async t => {
  const runtime = fake();
  const {directory, service, taskId} = await fixture(t, runtime.launch);
  const session = await service.start({id:crypto.randomUUID(),taskId,revision:1});
  const output = 'BEGIN\r\n' + 'x'.repeat(21 * 1024 * 1024) + '\r\nEND 🌿';
  runtime.launches[0].pty.emit(output);
  const messages = [];
  const detach = await service.attach(session.id, message => messages.push(message));
  assert.equal(messages[0].data, output);
  detach();
  const source = await service.openTerminal(session.id, () => {});
  let replay = '', offset = 0;
  while (offset < source.state().length) {const chunk = source.read(offset); replay += chunk.data; offset = chunk.next;}
  assert.equal(replay, output); source.close();
  await service.close();
  assert.equal(await readFile(path.join(directory,'sessions',session.id+'.log'),'utf8'), output);
});

test('Claude selection is persisted, validated, and reused on stop/resume', async t => {
  const runtime = fake(); let notify;
  const threadId = crypto.randomUUID();
  const {store, service, taskId} = await fixture(t, runtime.launch, async (bin, cwd, activity, request, completed, options) => {
    assert.equal(options.provider, 'claude'); notify = activity;
    return {args: ['--settings', '/settings.json'], close: async () => {}};
  });
  const id = crypto.randomUUID();
  assert.throws(() => service.start({id, taskId, revision: 1, provider: 'other'}));
  const row = await service.start({id, taskId, revision: 1, provider: 'claude'});
  assert.equal(row.snapshot.provider, 'claude');
  assert.equal(runtime.launches[0].bin, process.env.FACTORY_CLAUDE_BIN || 'claude');
  assert.ok(runtime.launches[0].args.includes('--session-id'));
  await assert.rejects(service.start({id, taskId, revision: 1, provider: 'codex'}), /provider/);
  notify('idle', threadId);
  await eventually(async () => (await store.session.fetch(sessionQuery))[0].snapshot.threadId === threadId);
  await service.stop(id);
  await eventually(async () => (await store.session.fetch(sessionQuery))[0].state === 'stopped');
  await service.resume(id);
  assert.equal(runtime.launches.length, 2);
  assert.ok(runtime.launches[1].args.includes('--resume'));
  assert.ok(runtime.launches[1].args.includes(threadId));
  assert.equal((await store.session.fetch(sessionQuery))[0].snapshot.provider, 'claude');
});

test('resume preserves runtime activity and thread identity after starting the new terminal', async t => {
  const terminal = fake(); let notify;
  const f = await fixture(t, terminal.launch, async (bin, cwd, activity) => {
    notify = activity; activity('idle', 'saved-thread');
    return {args: [], close: async () => {}};
  });
  const session = await f.service.start({id: crypto.randomUUID(), taskId: f.taskId, revision: 1, provider: 'claude'});
  const row = async () => (await f.store.session.fetch(sessionQuery))[0];
  await eventually(async () => (await row()).activity === 'idle');
  await f.service.stop(session.id);
  await eventually(async () => (await row()).state === 'stopped');
  await f.service.resume(session.id);
  await eventually(async () => (await row()).activity === 'idle');
  assert.equal((await row()).state, 'running');
  assert.equal((await row()).snapshot.threadId, 'saved-thread');
  notify('working', 'saved-thread');
  await eventually(async () => (await row()).activity === 'working');
});
