import {Show, createMemo, createSignal, onCleanup, onMount} from 'solid-js';
import type {IntegrationCardFrameProps} from '../../integrations/src/ui';

export function CardFrame(props: IntegrationCardFrameProps & {
  readonly?: boolean;
  fullscreen?: boolean;
  onFullscreen?: () => void;
  onExitFullscreen?: () => void;
  onDelete?: () => void;
  onContentHeight?: (height: number) => void;
}) {
  let root!: HTMLDivElement;
  const [intro, setIntro] = createSignal(true), [hovered, setHovered] = createSignal(false), [focused, setFocused] = createSignal(false);
  const visible = createMemo(() => intro() || hovered() || focused());
  const syncFocus = () => requestAnimationFrame(() => setFocused(!!root.querySelector(':focus-visible')));
  const receive = (event: MessageEvent) => {
    const frame = root.querySelector('iframe');
    if (!frame || event.source !== frame.contentWindow || event.data?.type !== 'hydra-card-hover' || typeof event.data.value !== 'boolean') return;
    setHovered(event.data.value);
  };
  onMount(() => {
    const timer = setTimeout(() => setIntro(false), 2500);
    const trackPointer = (event: PointerEvent) => {
      const card = root.closest('.wb-card') || root;
      setHovered(event.composedPath().includes(card));
    };
    window.addEventListener('message', receive);
    document.addEventListener('pointermove', trackPointer, true);
    // Content-sized cards report their natural height (unscaled, in board units).
    const sizer = props.fitContent ? new ResizeObserver(() => props.onContentHeight?.(root.offsetHeight)) : undefined;
    sizer?.observe(root);
    onCleanup(() => {clearTimeout(timer); sizer?.disconnect(); window.removeEventListener('message', receive); document.removeEventListener('pointermove', trackPointer, true);});
  });
  return <div ref={root} class="wb-card-frame" classList={{'wb-card-frame-visible': visible(), 'wb-card-frame-compact': !!props.compact, 'wb-card-frame-fit': !!props.fitContent}}
    onPointerMove={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocusIn={syncFocus} onFocusOut={syncFocus}>
    <header class="wb-card-frame-toolbar" classList={{'wb-card-frame-drag': !props.compact}}>
      <Show when={!props.compact}><span class="wb-card-frame-leading">{props.leading}</span>
      <div class="wb-card-frame-title">{props.title}</div></Show>
      <span class="wb-card-frame-actions">{props.actions}</span>
      <span class="wb-card-frame-default">
        <Show when={props.fullscreen}><button aria-label="Close fullscreen" onClick={props.onExitFullscreen}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg><span>Close</span></button></Show>
        <Show when={!props.fullscreen && !props.readonly && props.fullscreenable !== false}><button aria-label="Fullscreen pane" title="Fullscreen pane" onClick={props.onFullscreen}>⛶</button></Show>
        <Show when={!props.fullscreen && !props.readonly}><button aria-label="Delete card" onClick={props.onDelete}>×</button></Show>
      </span>
    </header>
    <div class="wb-card-frame-body">{props.children}</div>
  </div>;
}
