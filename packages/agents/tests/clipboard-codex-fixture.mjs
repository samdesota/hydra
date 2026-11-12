// Offline app-server fixture: forks persist separate histories across processes.
import {createInterface} from 'node:readline';
import {readFile, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
if (!process.argv.includes('app-server')) {console.log('codex-cli 0.160.1'); process.exit(0);}
const file = id => path.join(process.env.HYDRA_AGENT_FIXTURE, id + '.json');
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
for await (const line of createInterface({input: process.stdin})) {
  const {id, method, params} = JSON.parse(line);
  if (id === undefined || !method) continue;
  let result = {};
  if (method === 'initialize') result = {userAgent: 'codex_cli_rs/0.160.1'};
  if (method === 'account/read') result = {account: {type: 'chatgpt'}};
  if (method === 'model/list') result = {data: [{model: 'fixture-model', displayName: 'Test model', isDefault: true}], nextCursor: null};
  if (method.startsWith('thread/')) {
    const threadId = method === 'thread/resume' ? params.threadId : randomUUID();
    if (method === 'thread/start') await writeFile(file(threadId), '[]');
    if (method === 'thread/fork') await writeFile(file(threadId), await readFile(file(params.threadId)));
    result = {thread: {id: threadId}};
  }
  if (method === 'turn/start') {
    const history = JSON.parse(await readFile(file(params.threadId), 'utf8'));
    history.push(params.input[0].text.split('User message:\n').at(-1));
    await writeFile(file(params.threadId), JSON.stringify(history));
    const turnId = randomUUID();
    emit({id, result: {turn: {id: turnId}}});
    emit({method: 'item/completed', params: {threadId: params.threadId, turnId, item: {id: randomUUID(), type: 'agentMessage', phase: 'final_answer', text: 'Conversation history: ' + history.join(' → ')}}});
    emit({method: 'turn/completed', params: {threadId: params.threadId, turn: {id: turnId, status: 'completed'}}});
    continue;
  }
  emit({id, result});
}
