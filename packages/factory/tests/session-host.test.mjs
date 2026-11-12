import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {connectSessionHost} from '../server/session-host-client.mjs';

test('detached session host keeps a real PTY alive across client disconnects and replays output on reconnect', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'factory-host-test-'));
  const entrypoint = path.join(folder, 'host.mjs');
  await writeFile(entrypoint, `import {runSessionHost} from ${JSON.stringify(new URL('../server/session-host.mjs', import.meta.url).href)};
process.umask(0o077);
await runSessionHost(process.argv[2], {startRuntime: async (bin, cwd, notify, request, completed) => {
 notify('idle', 'saved-thread'); completed('saved-thread:turn');
 return {args: [], close: async () => {}, planningContext: async () => ({threadId:'saved-thread',text:'Retained plan'})};
}});`);
  let client = await connectSessionHost(folder, {entrypoint});
  t.after(async () => {await client?.shutdown().catch(() => {}); await rm(folder, {recursive: true, force: true});});
  await client.runtime(process.execPath, folder, () => {}, () => {}, () => {});
  const code = `console.log('HISTORY_START' + 'x'.repeat(20 * 1024 * 1024) + 'READY'); process.stdin.on('data', data => console.log('ECHO:'+data.toString().trim())); setInterval(()=>{},1000);`;
  const pty = await client.launch(process.execPath, ['-e', code], {cwd: folder, env: process.env, name:'xterm',cols:80,rows:24});
  pty.onData(() => {}); pty.onExit(() => {});
  async function until(fn) {for(let i=0;i<100;i++){if(await fn())return;await new Promise(r=>setTimeout(r,20));}throw new Error('Host state did not settle');}
  await until(async () => (await client.status()).length >= 20 * 1024 * 1024 + 20);
  client.detach();
  client = await connectSessionHost(folder, {create:false});
  let activity, completed;
  const runtime = await client.runtime(process.execPath, folder, value => {activity=value;}, () => {}, value => {completed=value;});
  const restored = await client.launch(process.execPath, [], {}, true);
  assert.match(restored.history, /^HISTORY_START/); assert.ok(restored.history.length > 20 * 1024 * 1024); assert.match(restored.history, /READY/); assert.equal(activity,'idle'); assert.equal(completed,'saved-thread:turn');
  assert.equal((await runtime.planningContext()).threadId,'saved-thread');
  let live = ''; restored.onData(data => {live += data;}); restored.onExit(() => {}); restored.write('after restart\r');
  await until(async () => live.includes('ECHO:after restart'));
  assert.equal((await client.status()).running,true);
  await restored.kill('SIGTERM'); assert.equal((await client.status()).running,false);
  const next = await client.launch(process.execPath, ['-e', "console.log('NEW_PTY'); setInterval(()=>{},1000);"], {cwd:folder,env:process.env,name:'xterm',cols:80,rows:24});
  assert.equal(next.history, undefined);
  let appended = ''; next.onData(data => {appended += data;}); next.onExit(() => {});
  await until(() => appended.includes('NEW_PTY'));
  assert.ok(!appended.includes('HISTORY_START'));
  await next.kill('SIGTERM');
});

for (const provider of ['codex', 'claude']) test(`${provider}: Factory restart reconnects to the same live agent process; merging closes it`, async t => {
  const {openStore} = await import('../server/store.mjs');
  const {createSessionService} = await import('../server/sessions.mjs');
  const {git} = await import('../server/change-snapshot.mjs');
  const {mkdir} = await import('node:fs/promises');
  const {sessionQuery} = await import('../src/model.ts');
  const folder = await mkdtemp(path.join(tmpdir(), 'factory-service-host-')), repo = path.join(folder, 'repo'), db = path.join(folder, 'db');
  await mkdir(repo); await git(repo, ['init']); await writeFile(path.join(repo, 'source.txt'), 'source'); await git(repo, ['add', '.']); await git(repo, ['-c','user.name=Test','-c','user.email=test@example.com','commit','-m','Initial']);
  await git(repo, ['init','--bare',path.join(folder,'origin.git')]);
  await git(repo, ['remote','add','origin',path.join(folder,'origin.git')]);
  await git(repo, ['push','origin','HEAD:refs/heads/main']);
  const entrypoint = path.join(folder, 'host.mjs');
  await writeFile(entrypoint, `import {runSessionHost} from ${JSON.stringify(new URL('../server/session-host.mjs', import.meta.url).href)};
import pty from ${JSON.stringify(import.meta.resolve('node-pty'))};
process.umask(0o077);
await runSessionHost(process.argv[2], {
 startRuntime: async (bin,cwd,notify) => {notify('idle','retained-thread');return {args:[],close:async()=>{},planningContext:async()=>({threadId:'retained-thread',text:'Plan'})};},
 launch: (bin,args,options) => pty.spawn(process.execPath,['-e',"console.log('HOST_PID:'+process.pid);process.stdin.on('data',data=>console.log('REPLY:'+data.toString().trim()));setInterval(()=>{},1000);"],options)
});`);
  let store = await openStore(db), service;
  const options = {repository: repo, persistent:true, connectHost:(key, options)=>connectSessionHost(key,{...options,entrypoint})};
  service = await createSessionService(store, db, options);
  let id;
  t.after(async () => {if(id) await service.stop(id).catch(()=>{}); await service.close(); await store.close(); await rm(folder,{recursive:true,force:true});});
  const taskId=crypto.randomUUID(); await store.session.dispatch('createTask',{id:taskId,title:'Keep session',description:'',criteria:'',verification:'',repository:repo,status:'todo',priority:'none',labels:[]});
  id=crypto.randomUUID(); await service.start({id,taskId,revision:1,provider});
  let text=''; let detach=await service.attach(id,message=>{if(message.type==='history')text=message.data;else if(message.type==='output')text+=message.data;});
  async function until(fn){for(let i=0;i<100;i++){if(await fn())return;await new Promise(r=>setTimeout(r,20));}throw new Error('Service did not settle');}
  await until(()=>text.includes('HOST_PID:'));
  const before=text.match(/HOST_PID:\d+/)[0]; detach();
  await service.close(); await store.close();
  store=await openStore(db); service=await createSessionService(store,db,options);
  assert.equal((await store.session.fetch(sessionQuery))[0].state,'running');
  assert.equal((await store.session.fetch(sessionQuery))[0].snapshot.provider,provider);
  assert.equal((await store.session.fetch(sessionQuery))[0].snapshot.threadId,'retained-thread');
  detach=await service.attach(id,message=>{if(message.type==='history')text=message.data;else if(message.type==='output')text+=message.data;});
  assert.ok(text.includes(before)); assert.equal(text.match(/HOST_PID:/g).length,1);
  service.input(id,'Still here\r'); await until(()=>text.includes('REPLY:Still here'));
  await service.merged(taskId); assert.equal((await store.session.fetch(sessionQuery))[0].state,'merged'); detach();
});

test('host read failures retry and restore authoritative activity without another agent event', async t => {
  const {default: net} = await import('node:net');
  const {createHash} = await import('node:crypto');
  const key = crypto.randomUUID();
  const address = `/tmp/factory-${process.getuid?.() || 0}-${createHash('sha256').update(key).digest('hex').slice(0, 24)}.sock`;
  let failRead = true, reads = 0;
  const server = net.createServer(socket => {
    let buffer = '';
    socket.on('data', data => {
      buffer += data;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
        let result = {running: true, activity: 'idle', threadId: 'thread', length: 0};
        if (message.method === 'runtime') result = {args: []};
        if (message.method === 'read') {
          reads++;
          if (failRead) {failRead = false; socket.write(JSON.stringify({id: message.id, error: 'Temporary read failure'}) + '\n'); continue;}
          result = {running: true, data: 'recovered', next: 9};
        }
        socket.write(JSON.stringify({id: message.id, result}) + '\n');
      }
    });
  });
  await new Promise(resolve => server.listen(address, resolve));
  const client = await connectSessionHost(key, {create: false});
  t.after(async () => {client.detach(); await new Promise(resolve => server.close(resolve));});
  const activities = [];
  await client.runtime('claude', '/', value => activities.push(value), () => {}, () => {});
  const pty = await client.launch('claude', [], {}, true);
  let output = ''; pty.onData(data => {output += data;}); pty.onExit(() => {});
  for (let i = 0; i < 150 && !output; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(reads >= 2); assert.match(output, /recovered/);
  assert.deepEqual(activities, ['idle', 'unknown', 'idle']);
});
