import {createEffect, createSignal, onCleanup, For, Show} from 'solid-js';
import './review-screenshots.css';

export function ReviewScreenshots(props: {runId: string; screenshots: string[]}) {
  const [selected, setSelected] = createSignal(0);
  let dialog!: HTMLDialogElement;
  const source = (name: string) => `/api/reviews/${props.runId}/${name}`;
  const move = (direction: number) => setSelected(index => (index + direction + props.screenshots.length) % props.screenshots.length);
  createEffect(() => {
    props.runId; props.screenshots;
    dialog?.close(); setSelected(0);
  });
  onCleanup(() => dialog?.close());
  return <section class="review-screenshots" aria-label="Screenshots">
    <header><strong>Screenshots</strong><span>{props.screenshots.length} · Click to expand</span></header>
    <div class="review-screenshot-grid"><For each={props.screenshots}>{(name, index) =>
      <button type="button" aria-label={`View screenshot ${index() + 1}`} onClick={() => {setSelected(index()); dialog.showModal();}}>
        <img class="review-screenshot" src={source(name)} alt={`Implementation verification screenshot ${index() + 1}`}/>
        <span>Screenshot {index() + 1}<span aria-hidden="true">⤢</span></span>
      </button>
    }</For></div>
    <dialog ref={dialog} class="screenshot-lightbox" aria-label="Screenshot viewer" onClick={event => {if (event.target === dialog) dialog.close();}} onKeyDown={event => {
      if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); dialog.close(); return;}
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {event.preventDefault(); event.stopPropagation(); move(event.key === 'ArrowRight' ? 1 : -1);}
    }}>
      <header><span role="status" aria-live="polite">Screenshot {selected() + 1} of {props.screenshots.length}</span><button type="button" autofocus aria-label="Close screenshot viewer" onClick={() => dialog.close()}>Close <kbd>Esc</kbd></button></header>
      <div class="screenshot-lightbox-stage">
        <Show when={props.screenshots.length > 1}><button class="screenshot-previous" type="button" aria-label="Previous screenshot" onClick={() => move(-1)}>‹</button></Show>
        <Show when={props.screenshots[selected()]}>{name => <img src={source(name())} alt={`Implementation verification screenshot ${selected() + 1}`}/>}</Show>
        <Show when={props.screenshots.length > 1}><button class="screenshot-next" type="button" aria-label="Next screenshot" onClick={() => move(1)}>›</button></Show>
      </div>
      <footer>{props.screenshots.length > 1 ? '← → to browse · Esc to close' : 'Esc to close'}</footer>
    </dialog>
  </section>;
}
