import type {Transaction} from '@438d/hydb';
import {boards, placements, applyChange, type Change} from '../src/schema.ts';
import {cardSchema} from '../src/model.ts';
import {loadBoard, saveBoard, jsonData} from '../src/records.ts';

// Most edits touch no relationships. Keep typing, resizing, dragging one card,
// and board renaming independent of the board's total content size.
export async function changeBoard(transaction: Transaction, input: Change) {
  const row = await transaction.get(boards, [input.id]);
  if (!row && input.type !== 'create') throw new Error('Whiteboard not found');
  if (input.type === 'create' && row) return;
  if (input.type === 'rename') {
    if (row!.title !== input.title) await transaction.update(boards, [input.id], {title: input.title});
    return;
  }
  if (input.type === 'setEmoji') {
    if (row!.emoji !== input.emoji) await transaction.update(boards, [input.id], {emoji: input.emoji});
    return;
  }
  if (input.type === 'moveCards' && !input.memberships) {
    for (const cardId of new Set(input.cardIds)) {
      const record = await transaction.get(placements, [input.id, cardId]);
      if (!record) throw new Error('Card no longer exists');
      const card = cardSchema.parse({...record.data, x: record.data.x + input.dx, y: record.data.y + input.dy});
      if (JSON.stringify(card) !== JSON.stringify(record.data))
        await transaction.update(placements, [input.id, cardId], {data: jsonData(card)});
    }
    return;
  }
  if (input.type === 'patchCard' && input.patch.files === undefined) {
    const record = await transaction.get(placements, [input.id, input.cardId]);
    if (!record) throw new Error('Card no longer exists');
    const card = jsonData(cardSchema.parse({...record.data, ...input.patch}));
    if (JSON.stringify(card) !== JSON.stringify(record.data))
      await transaction.update(placements, [input.id, input.cardId], {data: card});
    return card;
  }
  const before = await loadBoard(transaction, input.id);
  await saveBoard(transaction, before, applyChange(before, input));
}
