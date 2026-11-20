import {randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import path from 'node:path';
import {hydb} from '@438d/hydb';
import {sessions, turns, work, events, sessionBoards, sessionApprovals, sessionEfforts, sessionConnections, turnAttachments} from './store.mjs';

// Provider history and Hydra's presentation history must both be independent.
// The service serializes this with sends so the source cannot change mid-copy.
export async function duplicateConversations({store, adapters, readBoard, running}, copies, commit) {
  const rows = [], checkpoints = [];
  let persisted = false;
  const all = (table, id) => store.database.fetch(hydb.query(table).where(r => r.sessionId.eq(id)).many());
  try {
    for (const {source, destination} of copies) {
      const board = await readBoard(source.boardId);
      if (!board?.cards.some(card => card.id === source.cardId && card.kind === 'conversation' && card.sessionId === source.sessionId)) throw new Error('Original conversation is no longer available.');
      if (await store.get(sessions, destination.sessionId)) throw new Error('Destination session already exists.');
      const session = await store.get(sessions, source.sessionId);
      if (!session) continue; // An unstarted conversation has no provider history yet.
      const binding = await store.get(sessionBoards, session.id);
      if (binding?.boardId !== source.boardId || binding?.cardId !== source.cardId) throw new Error('Conversation belongs to a different card.');
      if (session.activeTurn || running.has(session.id)) throw new Error('Wait for the conversation to finish or stop it before copying.');
      const adapter = adapters[session.provider];
      if (!adapter?.duplicate) throw new Error('This provider cannot duplicate conversations.');
      const fork = await adapter.duplicate({session, checkpoint: await store.checkpoint(session.id)});
      const id = destination.sessionId;
      if (fork.checkpoint !== undefined) {checkpoints.push(id); await store.checkpoint(id, fork.checkpoint);}
      rows.push([sessions, {...session, id, resumeId: fork.resumeId || '', createdAt: Date.now(), activeTurn: ''}]);
      rows.push([sessionBoards, {id, boardId: destination.boardId, cardId: destination.cardId}]);
      for (const table of [sessionApprovals, sessionEfforts, sessionConnections]) {
        const row = await store.get(table, session.id);
        if (row) rows.push([table, {...row, id}]);
      }
      const sourceTurns = await all(turns, session.id);
      const turnIds = new Map(sourceTurns.map(turn => [turn.id, randomUUID()]));
      const copyTurn = turn => ({...turn, id: turnIds.get(turn.id), sessionId: id});
      const copyWork = item => ({...item, id: `${turnIds.get(item.turnId)}-${Buffer.from(item.itemId).toString('base64url')}`, sessionId: id, turnId: turnIds.get(item.turnId)});
      for (const turn of sourceTurns) rows.push([turns, copyTurn(turn)]);
      // Attachment files are immutable too; the copy references the same bytes.
      for (const row of await all(turnAttachments, session.id)) rows.push([turnAttachments, {...row, id: turnIds.get(row.id), sessionId: id}]);
      // Payloads are immutable blobs; only their references are shared.
      for (const item of await all(work, session.id)) rows.push([work, copyWork(item)]);
      for (const event of await all(events, session.id)) rows.push([events, {...event, id: `${id}-${event.sequence}`, sessionId: id,
        data: event.data.type === 'turn' ? {...event.data, turn: copyTurn(event.data.turn)} : {...event.data, item: copyWork(event.data.item)}}]);
    }
    await store.transact(async tx => {
      for (const [table, row] of rows) await tx.insert(table, row);
    });
    persisted = true;
    await commit();
  } catch (error) {
    if (persisted) await store.transact(async tx => {for (const [table, row] of rows.toReversed()) await tx.delete(table, [row.id]);});
    for (const id of checkpoints) await rm(path.join(store.directory, 'payloads', 'checkpoint-' + id), {force: true});
    throw error;
  }
}
