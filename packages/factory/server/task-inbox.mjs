import {readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {sessionQuery, taskQuery} from '../src/model.ts';
import {repoRoot} from './paths.mjs';
import {taskRequest, taskInboxDirectory} from './task-request.mjs';

const submission = taskRequest.extend({id: z.uuid(), submittedAt: z.iso.datetime()});

async function respond(folder, id, result) {
  const temp = path.join(folder, `.${id}.done.tmp`);
  await writeFile(temp, JSON.stringify(result), {mode: 0o600});
  await rename(temp, path.join(folder, `${id}.done.json`));
}

// Imports tasks agents submitted through the `create_task` tool. The request's
// UUID becomes the task ID, so a request read twice creates one task.
export async function receiveCreatedTasks(store, directory) {
  const sessions = await store.database.fetch(sessionQuery);
  let taskRows;
  for (const session of sessions) {
    const folder = taskInboxDirectory(directory, session.id);
    for (const name of (await readdir(folder).catch(() => [])).sort()) {
      const id = name.slice(0, -'.json'.length);
      if (!name.endsWith('.json') || name.endsWith('.done.json') || !z.uuid().safeParse(id).success) continue;
      const file = path.join(folder, name);
      let request;
      try {
        const raw = await readFile(file, 'utf8');
        if (raw.length > 65536) throw new Error('Task request is too large.');
        request = submission.parse(JSON.parse(raw));
        if (request.id !== id) throw new Error('Task request identity does not match its file.');
      } catch (error) {
        await respond(folder, id, {error: error instanceof z.ZodError ? 'Invalid task request.' : error.message});
        await rm(file, {force: true}); continue;
      }
      taskRows ??= await store.session.fetch(taskQuery);
      const origin = taskRows.find(task => task.id === session.taskId);
      const description = `${request.description}\n\n---\n_Created by a ${session.snapshot.provider === 'claude' ? 'Claude' : 'Codex'} session${origin ? ` in FAC-${origin.number}` : ''}._`;
      await store.session.dispatch('createTask', {id, title: request.title, description, criteria: '', verification: '', repository: origin?.repository || repoRoot, status: 'todo', priority: 'none', labels: []});
      taskRows = await store.session.fetch(taskQuery);
      const created = taskRows.find(task => task.id === id);
      await respond(folder, id, {id, number: created.number});
      await rm(file, {force: true});
    }
  }
}

export function createTaskInbox(store, directory, {interval = 300} = {}) {
  let busy = false, closed = false, running = Promise.resolve();
  const timer = setInterval(() => {
    if (busy || closed) return;
    busy = true;
    running = receiveCreatedTasks(store, directory).catch(error => console.error('Factory task inbox:', error.message)).finally(() => {busy = false;});
  }, interval);
  return {async close() {closed = true; clearInterval(timer); await running;}};
}
