import type {Rect} from './selection';

export function fitViewport(rect: Rect, width: number, height: number): Viewport {
  const zoom = Math.min(1, Math.max(1, width - 32) / Math.max(1, rect.width), Math.max(1, height - 32) / Math.max(1, rect.height));
  return {zoom, pan: {x: width / 2 - (rect.x + rect.width / 2) * zoom, y: height / 2 - (rect.y + rect.height / 2) * zoom}};
}

// Fit the union of every card and group frame; empty boards have nothing to center.
export function fitContent(rects: Rect[], width: number, height: number): Viewport | undefined {
  if (!rects.length) return;
  const x = Math.min(...rects.map(rect => rect.x)), y = Math.min(...rects.map(rect => rect.y));
  const right = Math.max(...rects.map(rect => rect.x + rect.width)), bottom = Math.max(...rects.map(rect => rect.y + rect.height));
  return fitViewport({x, y, width: right - x, height: bottom - y}, width, height);
}

// Shift-1 is the common canvas "fit all" key; match the physical key so layouts that type another symbol still work.
export const CENTER_SHORTCUT = '⇧1';
export const isCenterShortcut = (event: Pick<KeyboardEvent, 'code' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>) =>
  event.code === 'Digit1' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;

export type Viewport = {pan: {x: number; y: number}; zoom: number};
type Point = {x: number; y: number};

// Keep the world point beneath the old anchor beneath its translated position.
export function transformViewport(view: Viewport, scale: number, anchor: Point, translation: Point = {x: 0, y: 0}): Viewport {
  const zoom = Math.max(.25, Math.min(2, view.zoom * scale));
  const factor = zoom / view.zoom;
  return {zoom, pan: {
    x: anchor.x + translation.x - (anchor.x - view.pan.x) * factor,
    y: anchor.y + translation.y - (anchor.y - view.pan.y) * factor,
  }};
}

type Storage = {getItem(key: string): string | null; setItem(key: string, value: string): void};
export const defaultViewport = (): Viewport => ({pan: {x: 0, y: 0}, zoom: 1});

function valid(value: unknown): value is Viewport {
  const view = value as Viewport | null;
  return !!view && Number.isFinite(view.pan?.x) && Number.isFinite(view.pan?.y)
    && Number.isFinite(view.zoom) && view.zoom > 0 && view.zoom <= 2;
}

// View preferences belong to this profile, not the portable board document.
export function createViewportStore(storage: () => Storage) {
  const memory = new Map<string, Viewport>();
  const key = (id: string) => `hydra.whiteboard.viewport.v1.${id}`;
  return {
    read(id: string): Viewport {
      if (memory.has(id)) return structuredClone(memory.get(id)!);
      try {
        const value: unknown = JSON.parse(storage().getItem(key(id)) || 'null');
        if (valid(value)) return structuredClone(value);
      } catch {}
      return structuredClone(memory.get(id) || defaultViewport());
    },
    write(id: string, value: Viewport) {
      if (!valid(value)) return;
      memory.set(id, structuredClone(value));
      try {storage().setItem(key(id), JSON.stringify(value));} catch {}
    },
  };
}

export const viewportStore = createViewportStore(() => localStorage);
