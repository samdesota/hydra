// Read only from the active conversation's board capability. Preview failure must
// not discard an approval or imply that an unverified current value was read.
export async function approvalPreview(payload, whiteboard) {
  if (!payload.cardEdit || !whiteboard) return payload;
  try {
    const result = await whiteboard.call('read_whiteboard_card', {id: payload.cardEdit.id});
    const card = JSON.parse(result.content[0].text);
    if (typeof card.content !== 'string' || card.kind === 'conversation') return payload;
    return {...payload, display: {...payload.display,
      label: card.content.split('\n').find(line => line.trim())?.slice(0, 100) || 'Untitled card',
      before: card.content.slice(0, 500) + (card.content.length > 500 || card.nextOffset ? '…' : '')}};
  } catch {return payload;}
}
