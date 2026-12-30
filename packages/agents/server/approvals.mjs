import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {hydb} from '@438d/hydb';
import {work} from './store.mjs';
const answerInput = z.object({answers: z.record(z.string(), z.string().max(10000))}).strict();

// Call under the service's serialization lock; never hold the lock waiting for a user.
export function approvalRegistry(store, publish, notifications) {
  const pending = new Map();
  async function update(key, status, payload) {
    const row = await store.get(work, key);
    if (!row || row.status !== 'pending') return;
    const patch = {status, ...(payload ? {payload} : {})};
    await store.transact(async tx => {
      await tx.update(work, [key], patch);
      await publish(tx, row.sessionId, {type: 'work', item: {...row, ...patch}});
    });
    notifications.emit(row.sessionId);
  }
  return {
    add(key, sessionId, turnId, event, signal) {pending.set(key, {sessionId, turnId, event, signal});},
    waiting: turnId => [...pending.values()].some(entry => entry.turnId === turnId),
    async resolve(key, status = 'resolved') {pending.delete(key); await update(key, status);},
    async clear(turnId) {
      for (const [key, entry] of pending) if (entry.turnId === turnId) {pending.delete(key); entry.event.expire?.(); await update(key, 'expired');}
      // Also clear persisted requests left behind by a worker restart.
      for (const row of await store.database.fetch(hydb.query(work).where(r => r.turnId.eq(turnId)).many())) {
        if (row.kind === 'approval' && row.status === 'pending') await update(row.id, 'expired');
        if (row.kind === 'auto-review' && row.status === 'inProgress') {
          const patch = {status: 'aborted', text: 'Automatic review · Aborted'};
          await store.transact(async tx => {
            await tx.update(work, [row.id], patch);
            await publish(tx, row.sessionId, {type: 'work', item: {...row, ...patch}});
          });
          notifications.emit(row.sessionId);
        }
      }
    },
    async answer(sessionId, key, value) {
      const entry = pending.get(key);
      if (!entry || entry.sessionId !== sessionId || entry.signal.aborted) throw new Error('This approval is no longer active. Send a message to retry the action.');
      const {answers} = answerInput.parse(value), questions = entry.event.payload.questions;
      if (Object.keys(answers).length !== questions.length || questions.some(q => !q.options.some(o => o.label === answers[q.id]))) {
        throw new Error('Choose one of the offered options for every question.');
      }
      const payload = randomUUID();
      await store.payload(payload, {...entry.event.payload, answers});
      entry.signal.throwIfAborted();
      await entry.event.respond(answers);
      pending.delete(key);
      await update(key, 'answered', payload);
      return {ok: true};
    },
  };
}
