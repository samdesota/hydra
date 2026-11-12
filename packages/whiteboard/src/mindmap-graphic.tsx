import {For, Show, createMemo, createSignal} from 'solid-js';
const branchColors = ['#e68a86', '#b89ae3', '#63c5b3', '#e6ad70', '#84abe1', '#a3c970', '#cf94d6'];

import {layoutMindmap, parseMindmap, removeBranch, type Mindmap} from './mindmap';

export function MindmapGraphic(props: {content: string; readonly?: boolean; onDeleteRoot?: () => void; onDragStart?: (event: PointerEvent, origin: {x: number; y: number}) => void; onChange: (tree: Mindmap) => Promise<void>}) {
  const tree = createMemo(() => parseMindmap(props.content));
  const layout = createMemo(() => layoutMindmap(tree()));
  const [selected, setSelected] = createSignal<string>();
  let host!: HTMLDivElement;
  let pendingFocus: string | undefined;
  function focus(id: string) {queueMicrotask(() => {const input = [...host.querySelectorAll<HTMLTextAreaElement>('textarea')].find(input => input.dataset.nodeId === id); input?.focus(); input?.select();});}
  function add(parent: string, source = tree()) {
    if (tree().nodes.length >= 200) return;
    const id = crypto.randomUUID();
    pendingFocus = id;
    void props.onChange({nodes: [...source.nodes, {id, parent, label: 'New idea'}]});
  }
  async function remove(id: string) {
    const parent = tree().nodes.find(node => node.id === id)?.parent;
    if (!parent) {props.onDeleteRoot?.(); return;}
    await props.onChange(removeBranch(tree(), id)); setSelected(parent);
    queueMicrotask(() => [...host.querySelectorAll<HTMLElement>('.wb-mindmap-node')].find(node => node.dataset.nodeId === parent)?.focus());
  }
  // The central node doubles as a handle for the whole map: a press that moves
  // past the card's click threshold hands off to the card move gesture, while
  // a stationary press keeps its normal select/edit behavior.
  function trackRootDrag(event: PointerEvent, input: HTMLTextAreaElement | null) {
    const origin = {x: event.clientX, y: event.clientY}, view = host.ownerDocument.defaultView!;
    const clear = () => {view.removeEventListener('pointermove', move, true); view.removeEventListener('pointerup', clear, true); view.removeEventListener('pointercancel', clear, true);};
    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId || Math.hypot(next.clientX - origin.x, next.clientY - origin.y) < 4) return;
      clear(); input?.blur(); host.ownerDocument.getSelection()?.removeAllRanges();
      props.onDragStart?.(next, origin);
    };
    view.addEventListener('pointermove', move, true); view.addEventListener('pointerup', clear, true); view.addEventListener('pointercancel', clear, true);
  }
  return <div ref={host} class="wb-mindmap" aria-label="Mindmap" onKeyDown={event => event.stopPropagation()} onContextMenu={event => event.stopPropagation()}>
    <svg width={layout().width} height={layout().height} aria-hidden="true">
      <For each={tree().nodes.filter(node => node.parent !== null)}>{node => {
        const from = () => layout().nodes.find(item => item.id === node.parent)!;
        const to = () => layout().nodes.find(item => item.id === node.id)!;
        const path = () => {
          const start = from(), end = to(), side = end.side;
          const x1 = start.x + side * (start.width / 2 + (start.depth ? 6 : -4));
          const x2 = end.x - side * (end.width / 2 + 8);
          const bend = (x2 - x1) * .55;
          return `M ${x1} ${start.y} C ${x1 + bend} ${start.y}, ${x2 - bend} ${end.y}, ${x2} ${end.y}`;
        };
        return <path d={path()} style={{stroke: branchColors[to().branch % branchColors.length], 'stroke-width': `${Math.max(2, 8 - to().depth * 1.5)}px`}}/>;
      }}</For>
    </svg>
    <For each={tree().nodes.map(node => node.id)}>{id => {
      const node = () => tree().nodes.find(node => node.id === id)!;
      const position = () => layout().nodes.find(node => node.id === id)!;
      return <div class="wb-mindmap-node" data-node-id={id} tabindex={props.readonly ? undefined : 0}
        on:pointerdown={event => {
          if (props.readonly) return;
          event.stopPropagation();
          const target = event.target as HTMLElement, input = target.closest('textarea');
          if (target.closest('button')) return;
          // An already-focused label keeps native text selection by dragging.
          if (node().parent === null && event.button === 0 && props.onDragStart && !(input && input === (host.getRootNode() as Document | ShadowRoot).activeElement)) trackRootDrag(event, input);
          if (input) return;
          event.preventDefault(); setSelected(id); event.currentTarget.focus({preventScroll: true});
        }}
        onFocus={event => {if (event.target === event.currentTarget) setSelected(id);}}
        onKeyDown={event => {
          if (props.readonly || event.target !== event.currentTarget) return;
          if (event.key === 'Delete' || event.key === 'Backspace') {event.preventDefault(); void remove(id);}
          if (event.key === 'Enter') {event.preventDefault(); focus(id);}
          if (event.key === 'Escape') {setSelected(undefined); event.currentTarget.blur();}
        }} classList={{'wb-mindmap-root': node().parent === null, 'wb-mindmap-left': position().side < 0, 'wb-mindmap-selected': selected() === id && !props.readonly}}
        style={{left: `${position().x - position().width / 2}px`, top: `${position().y - (node().parent === null ? 0 : position().height / 2)}px`, transform: node().parent === null ? 'translateY(-50%)' : undefined, width: `${position().width}px`, height: node().parent === null ? 'auto' : `${position().height}px`, "--branch-color": branchColors[position().branch % branchColors.length]}}>
        <Show when={!props.readonly} fallback={<span>{node().label}</span>}>
          <textarea ref={element => queueMicrotask(() => {if (pendingFocus === id) {element.focus(); element.select(); pendingFocus = undefined;}})} rows={1} aria-label={node().parent === null ? 'Central idea' : 'Branch label'} data-node-id={id} value={node().label} maxLength={120}
            onFocus={() => setSelected(id)} onInput={event => props.onChange({nodes: tree().nodes.map(item => item.id === id ? {...item, label: event.currentTarget.value} : item)})}
            onKeyDown={event => {
              const source = {nodes: tree().nodes.map(item => item.id === id ? {...item, label: event.currentTarget.value} : item)};
              if (event.key === 'Backspace' && !event.isComposing && event.currentTarget.value === '') {event.preventDefault(); void remove(id); return;}
              if (event.key === 'Tab' && !event.shiftKey) {event.preventDefault(); add(id, source);}
              if (event.key === 'Enter') {event.preventDefault(); add(node().parent ?? id, source);}
              if (event.key === 'Escape') {event.currentTarget.blur(); setSelected(undefined);}
            }}/>
          <div class="wb-mindmap-actions">
            <button title="Add child (Tab)" aria-label="Add child" disabled={tree().nodes.length >= 200} onClick={() => add(id)}><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2v8M2 6h8"/></svg></button>
            <Show when={node().parent !== null}><button title="Add sibling (Enter)" aria-label="Add sibling" disabled={tree().nodes.length >= 200} onClick={() => add(node().parent!)}><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 2v5h6M7 4l3 3-3 3"/></svg></button>
              <button title="Delete this branch and its descendants" aria-label="Delete branch" onClick={() => remove(id)}><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg></button></Show>
          </div>
        </Show>
      </div>;
    }}</For>
  </div>;
}
