import {Show, createSignal, onMount} from 'solid-js';
import {FileImage} from './file-image';
import type {FileResolver} from './files';
import {linkHost, parseLink, typedUrl} from './link-card';
import type {Asset, Card} from './model';

// A compact web link: thumbnail, page title, short description and host.
// It never loads the live page; the title opens the board's link menu.
export function LinkCardView(props: {card: Card; asset?: Asset; resolveFile?: FileResolver; loading?: boolean}) {
  const link = () => parseLink(props.card.content);
  const url = () => link()?.url || '';
  const host = () => linkHost(url());
  return <div class="wb-link" data-loading={props.loading ? 'true' : undefined}>
    <div class="wb-link-thumb">
      <Show when={props.asset} fallback={<div class="wb-link-placeholder" aria-hidden="true"><span>{host().slice(0, 1).toUpperCase()}</span></div>}>
        <FileImage asset={props.asset} resolveFile={props.resolveFile} alt=""/>
      </Show>
    </div>
    <div class="wb-link-body">
      <a class="wb-link-title" href={url()} title={url()} draggable={false}>{link()?.title || host()}</a>
      <Show when={link()?.description || props.loading}>
        <p class="wb-link-description">{link()?.description || 'Fetching preview…'}</p>
      </Show>
      <span class="wb-link-host">{host()}</span>
    </div>
  </div>;
}

export function LinkPrompt(props: {x: number; y: number; onAdd(url: string): void; onClose(): void}) {
  let element!: HTMLFormElement, input!: HTMLInputElement;
  const [invalid, setInvalid] = createSignal(false);
  onMount(() => {
    element.showPopover();
    const bounds = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(props.x, window.innerWidth - bounds.width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(props.y, window.innerHeight - bounds.height - 8))}px`;
    input.focus();
  });
  return <form ref={element} popover="auto" class="wb-link-prompt" aria-label="Add web link" noValidate
    on:toggle={(event: ToggleEvent) => {if (event.newState === 'closed') props.onClose();}}
    onKeyDown={event => {event.stopPropagation(); if (event.key === 'Escape') {event.preventDefault(); element.hidePopover();}}}
    onSubmit={event => {
      event.preventDefault();
      const url = typedUrl(input.value);
      if (!url) {setInvalid(true); input.focus(); return;}
      props.onAdd(url); element.hidePopover();
    }}>
    <label for="wb-link-url">Web link</label>
    <input ref={input} id="wb-link-url" type="url" inputMode="url" placeholder="https://example.com" aria-invalid={invalid()} spellcheck={false}
      onInput={() => setInvalid(false)}/>
    <Show when={invalid()}><span class="wb-link-error" role="alert">Enter an HTTP(S) URL</span></Show>
    <div><button type="submit">Add link</button><button type="button" onClick={() => element.hidePopover()}>Cancel</button></div>
  </form>;
}
