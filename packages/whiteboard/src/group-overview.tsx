import {For, createEffect, createMemo, type Accessor} from 'solid-js';
import type {Rect} from './selection';

// Below this zoom the in-group 13px title is too small to read, so titles move to a screen-space layer.
export const OVERVIEW_ZOOM = .6;
// Titles keep one on-screen size and wrap to the group's width; they shrink only when the whole title no longer fits.
const TITLE_FONT = 18, MIN_TITLE_FONT = 9, INSET = 16;
// From the threshold down to this zoom the wrap width stays at the group's width here, so titles don't re-wrap
// right after fading in; the side padding that leaves at the threshold shrinks as the group gets smaller on screen.
const WRAP_HOLD_ZOOM = .45;

// Largest font in [MIN_TITLE_FONT, TITLE_FONT] at which the whole title fits inside the group; CSS clamps only at the minimum.
function fitTitle(title: HTMLElement, text: HTMLElement, maxHeight: number) {
  const fits = (size: number) => {
    title.style.fontSize = `${size}px`;
    return text.scrollWidth <= text.clientWidth && title.offsetHeight <= maxHeight;
  };
  text.style.webkitLineClamp = 'none';
  let low = MIN_TITLE_FONT, high = TITLE_FONT;
  if (fits(high)) return;
  while (high - low > .5) {const mid = (low + high) / 2; if (fits(mid)) low = mid; else high = mid;}
  title.style.fontSize = `${Math.floor(low)}px`;
  // Only a title that overflows even at the minimum size is clamped.
  if (!fits(Math.floor(low))) text.style.webkitLineClamp = '';
}

export type OverviewGroup = {id: string; title: string};

// Items are keyed by the stable group record so a title keeps its pointer capture while the group is dragged.
export function GroupOverview<T extends OverviewGroup>(props: {active: boolean; groups: Accessor<T[]>; rect(group: T): Rect; pan: Accessor<{x: number; y: number}>; zoom: Accessor<number>; selected?: string;
  onPointerDown(event: PointerEvent, group: T): void; onDblClick(group: T): void}) {
  // Kept mounted while zoomed in (hidden) so crossing the threshold can fade titles in and out.
  return <div class="wb-group-overview" classList={{'wb-group-overview-active': props.active}} aria-label="Group titles" aria-hidden={!props.active}>
    <For each={props.groups()}>{group => {
      let title!: HTMLDivElement, text!: HTMLSpanElement;
      const screen = () => {
        const zoom = props.zoom(), pan = props.pan(), rect = props.rect(group);
        return {x: pan.x + rect.x * zoom, y: pan.y + rect.y * zoom, width: rect.width * zoom, height: rect.height * zoom};
      };
      // Fitting depends only on the group's on-screen size and title, so panning never re-measures; hidden titles are not fitted.
      const size = createMemo(() => {
        const {width, height} = screen(), wrap = props.rect(group).width * Math.min(props.zoom(), WRAP_HOLD_ZOOM);
        return {wrap: Math.round(Math.min(width, wrap) - INSET), height: Math.round(height)};
      }, undefined, {equals: (a, b) => a.wrap === b.wrap && a.height === b.height});
      createEffect(() => {
        if (!props.active) return;
        group.title; title.style.maxWidth = `${Math.max(0, size().wrap)}px`;
        fitTitle(title, text, size().height - INSET);
      });
      return <div class="wb-group-overview-item" classList={{'wb-group-overview-selected': props.selected === group.id}} data-group-id={group.id}
        style={{left: `${screen().x}px`, top: `${screen().y}px`, width: `${screen().width}px`, height: `${screen().height}px`}}>
        <div ref={title} class="wb-group-overview-title" title={group.title} on:pointerdown={event => props.onPointerDown(event, group)}
          onDblClick={event => {event.stopPropagation(); props.onDblClick(group);}}><span ref={text}>{group.title}</span></div>
      </div>;
    }}</For>
  </div>;
}
