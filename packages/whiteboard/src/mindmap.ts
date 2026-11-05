import {z} from 'zod';

export const mindmapSchema = z.object({
  nodes: z.array(z.object({id: z.string().min(1).max(100), label: z.string().max(120), parent: z.string().max(100).nullable()})).min(1).max(200),
}).superRefine(({nodes}, ctx) => {
  const ids = new Set(nodes.map(node => node.id));
  if (ids.size !== nodes.length || nodes.filter(node => node.parent === null).length !== 1)
    ctx.addIssue({code: 'custom', message: 'Mindmaps require unique IDs and one root'});
  for (const node of nodes) {
    const seen = new Set([node.id]);
    let parent = node.parent;
    while (parent !== null) {
      if (!ids.has(parent) || seen.has(parent)) {ctx.addIssue({code: 'custom', message: 'Invalid or cyclic mindmap parent'}); break;}
      seen.add(parent); parent = nodes.find(item => item.id === parent)!.parent;
    }
  }
});
export type Mindmap = z.infer<typeof mindmapSchema>;
export const newMindmap = (): Mindmap => ({nodes: [{id: crypto.randomUUID(), label: 'Central idea', parent: null}]});
export function parseMindmap(content: string): Mindmap {return mindmapSchema.parse(JSON.parse(content));}
export function validMindmap(content: string) {try {parseMindmap(content); return true;} catch {return false;}}

// A central topic with balanced fans on both sides. Each subtree reserves its
// own vertical lane; label widths determine horizontal spacing and bounds.
export function layoutMindmap(tree: Mindmap) {
  const children = (id: string) => tree.nodes.filter(node => node.parent === id);
  const root = tree.nodes.find(node => node.parent === null)!;
  const size = (id: string) => {
    const label = tree.nodes.find(node => node.id === id)!.label;
    const width = Math.max(id === root.id ? 108 : 76, Math.min(220, [...label].length * 8 + 32));
    const lines = label.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil([...line].length * 8 / (width - 32))), 0);
    return {width, height: Math.max(36, lines * 20 + 16)};
  };
  const spans = new Map<string, number>();
  const span = (id: string): number => {
    if (!spans.has(id)) spans.set(id, Math.max(size(id).height + 40, children(id).reduce((sum, node) => sum + span(node.id), 0)));
    return spans.get(id)!;
  };
  const nodes: {id: string; x: number; y: number; width: number; height: number; side: number; branch: number; depth: number}[] = [
    {id: root.id, x: 0, y: 0, ...size(root.id), side: 0, branch: 0, depth: 0},
  ];
  const sides: typeof tree.nodes[] = [[], []];
  const totals = [0, 0];
  for (const node of children(root.id)) {
    const side = totals[0] <= totals[1] ? 0 : 1;
    sides[side].push(node); totals[side] += span(node.id);
  }
  function visit(id: string, x: number, y: number, side: number, branch: number, depth: number) {
    const bounds = size(id);
    nodes.push({id, x, y, ...bounds, side, branch, depth});
    const nested = children(id);
    let top = y - nested.reduce((sum, node) => sum + span(node.id), 0) / 2;
    for (const node of nested) {
      visit(node.id, x + side * (bounds.width / 2 + 100 + size(node.id).width / 2), top + span(node.id) / 2, side, branch, depth + 1);
      top += span(node.id);
    }
  }
  sides.forEach((branches, index) => {
    const side = index === 0 ? 1 : -1;
    let top = -totals[index] / 2;
    for (const node of branches) {
      const y = top + span(node.id) / 2;
      const fan = 160 - Math.min(40, Math.abs(y) * .15);
      visit(node.id, side * (size(root.id).width / 2 + fan + size(node.id).width / 2), y, side, children(root.id).indexOf(node), 1);
      top += span(node.id);
    }
  });
  const halfWidth = Math.max(200, ...nodes.map(node => Math.abs(node.x) + node.width / 2 + 40));
  const halfHeight = Math.max(150, ...nodes.map(node => Math.abs(node.y) + node.height / 2 + 70));
  return {width: halfWidth * 2, height: halfHeight * 2, nodes: nodes.map(node => ({...node, x: node.x + halfWidth, y: node.y + halfHeight}))};
}
export function removeBranch(tree: Mindmap, id: string): Mindmap {
  const removed = new Set([id]);
  for (let i = 0; i < tree.nodes.length; i++) for (const node of tree.nodes) if (node.parent && removed.has(node.parent)) removed.add(node.id);
  return {nodes: tree.nodes.filter(node => !removed.has(node.id))};
}
