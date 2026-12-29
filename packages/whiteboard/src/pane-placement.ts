import type {Rect} from './selection';

type Point = {x: number; y: number};
export const PANE_SIZE = {width: 520, height: 576};
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

// New panes grow from their center: the default size, or a corner that follows the dragged pointer.
export function panePlacement(center: Point, corner?: Point): Rect {
  const width = corner ? clamp(Math.abs(corner.x - center.x) * 2, 320, 2400) : PANE_SIZE.width;
  const height = corner ? clamp(Math.abs(corner.y - center.y) * 2, 240, 2400) : PANE_SIZE.height;
  return {x: center.x - width / 2, y: center.y - height / 2, width, height};
}
