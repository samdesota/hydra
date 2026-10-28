import {createContext} from 'solid-js';

// The canvas owns coordinates and persistence; conversation links only supply a URL.
export const BrowserPlacementContext = createContext<{
  drag(event: PointerEvent, url: string): void;
}>();

export function browserLink(value: string): string | undefined {
  try {const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? url.href : undefined;}
  catch {return undefined;}
}
