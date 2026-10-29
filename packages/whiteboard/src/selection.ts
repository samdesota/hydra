export type Rect = {x: number; y: number; width: number; height: number};
export function selectionRect(start: {x: number; y: number}, end: {x: number; y: number}): Rect {
  return {x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y)};
}
export function intersects(a: Rect, b: Rect) {
  return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
}
export function groupBounds(cards: Rect[]): Rect {
  if (!cards.length) return {x: 0, y: 0, width: 0, height: 0};
  const x = Math.min(...cards.map(card => card.x)) - 20, y = Math.min(...cards.map(card => card.y)) - 48;
  return {x, y, width: Math.max(...cards.map(card => card.x + card.width)) + 20 - x,
    height: Math.max(...cards.map(card => card.y + card.height)) + 20 - y};
}

// Resolve overlapping frames by area, then ID, independent of render order.
export function dropMemberships(cards: (Rect & {id: string})[], groups: (Rect & {id: string})[]) {
  return cards.flatMap(card => {
    const target = groups.filter(group => card.x >= group.x && card.y >= group.y &&
      card.x + card.width <= group.x + group.width && card.y + card.height <= group.y + group.height)
      .sort((a, b) => a.width * a.height - b.width * b.height || a.id.localeCompare(b.id))[0];
    return target ? [{cardId: card.id, groupId: target.id}] : [];
  });
}
