import {hydb, id, text, integer} from '@438d/hydb';
import {z} from 'zod';

// Floating windows hover above the shell instead of living in a pane. Like a
// tab, a window shows one URL: a web page, an installed app, or a Hydra page
// (agent conversation, whiteboard, book), so every kind of content a tab can
// show can also float. A window belongs to one workspace. Unpinned, it floats
// over every tab of that workspace; pinned, it appears only while its tab is
// on screen. Position and size are shell viewport pixels.
export const floatingWindows = hydb.table('floatingWindows', {
  id: id().primaryKey(), workspaceId: id().notNull(), url: text().notNull(), title: text().notNull(),
  pinnedTabId: text(), x: integer().notNull(), y: integer().notNull(),
  width: integer().notNull(), height: integer().notNull(),
  minimized: integer().notNull(), z: integer().notNull(),
});
export const MIN_FLOATING_WIDTH = 280, MIN_FLOATING_HEIGHT = 180;
const coordinate = z.number().int().min(-100_000).max(100_000);
export const floatingWindowRow = z.object({
  id: z.uuid(), workspaceId: z.uuid(), url: z.string().min(1).max(8192), title: z.string().max(500),
  pinnedTabId: z.uuid().nullable(), x: coordinate, y: coordinate,
  width: z.number().int().min(MIN_FLOATING_WIDTH).max(10_000), height: z.number().int().min(MIN_FLOATING_HEIGHT).max(10_000),
  minimized: z.number().int().min(0).max(1), z: z.number().int().nonnegative(),
});
export type FloatingWindow = z.infer<typeof floatingWindowRow>;
export const floatingWindowsQuery = hydb.query(floatingWindows).orderBy(row => row.z.asc()).many();
// Edits name only the fields they change and merge into the saved row, so a
// navigation and a title update racing each other both survive.
export const floatingPatch = floatingWindowRow.omit({id: true, workspaceId: true}).partial();
export type FloatingPatch = z.infer<typeof floatingPatch>;
export const floatingInputs = {
  putFloatingWindow: floatingWindowRow,
  patchFloatingWindow: z.object({id: z.uuid(), patch: floatingPatch}),
  removeFloatingWindows: z.array(z.uuid()),
};
/** Query rows type nullable columns loosely; normalize them for snapshots. */
export const floatingSnapshotRow = (row: Record<string, unknown>) => floatingWindowRow.parse({...row, pinnedTabId: row.pinnedTabId ?? null});

/**
 * Windows of the current workspace that belong on screen: unpinned ones, and
 * pinned ones whose tab is visible in a pane. Minimized windows go to the
 * taskbar; the rest are open. Both lists keep stacking order (lowest first).
 */
export function floatingOnScreen(rows: readonly FloatingWindow[], view: {workspaceId: string; visibleTabIds: readonly string[]}) {
  const here = rows.filter(row => row.workspaceId === view.workspaceId && (!row.pinnedTabId || view.visibleTabIds.includes(row.pinnedTabId)))
    .sort((a, b) => a.z - b.z);
  return {open: here.filter(row => !row.minimized), minimized: here.filter(row => row.minimized)};
}

/** Keeps a window reachable: at least `grip` pixels of its title bar stay inside the viewport. */
export function clampFloating(rect: {x: number; y: number; width: number; height: number}, viewport: {width: number; height: number}, grip = 80) {
  const width = Math.round(Math.max(MIN_FLOATING_WIDTH, Math.min(rect.width, Math.max(MIN_FLOATING_WIDTH, viewport.width))));
  const height = Math.round(Math.max(MIN_FLOATING_HEIGHT, Math.min(rect.height, Math.max(MIN_FLOATING_HEIGHT, viewport.height))));
  const x = Math.round(Math.min(Math.max(rect.x, grip - width), viewport.width - grip));
  const y = Math.round(Math.min(Math.max(rect.y, 0), Math.max(0, viewport.height - 36)));
  return {x, y, width, height};
}

// A window resizes from any edge (n, s, e, w) or corner ('ne', ...).
export type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type Rect = {x: number; y: number; width: number; height: number};
/** Resizes from one edge or corner, keeping the opposite sides fixed. */
export function resizeFrom(start: Rect, edge: Edge, dx: number, dy: number, viewport: {width: number; height: number}): Rect {
  let {x, y, width, height} = start;
  if (edge.includes('e')) width = start.width + dx;
  if (edge.includes('w')) width = start.width - dx;
  if (edge.includes('s')) height = start.height + dy;
  if (edge.includes('n')) height = start.height - dy;
  width = Math.max(MIN_FLOATING_WIDTH, width); height = Math.max(MIN_FLOATING_HEIGHT, height);
  if (edge.includes('w')) x = start.x + start.width - width;
  if (edge.includes('n')) {
    y = start.y + start.height - height;
    // The title bar never goes above the window: stop at the top instead.
    if (y < 0) {height += y; y = 0;}
  }
  if (edge.includes('e')) width = Math.min(width, viewport.width - x);
  if (edge.includes('s')) height = Math.min(height, viewport.height - y);
  return clampFloating({x, y, width, height}, viewport);
}

export const nextFloatingZ = (rows: readonly Pick<FloatingWindow, 'z'>[]) => Math.max(0, ...rows.map(row => row.z)) + 1;
