import {createEffect, createMemo, createSignal, onCleanup, For, Show} from 'solid-js';
import './review-screenshots.css';
import type {ImplementationRun, ScreenshotRound} from './model';

export function ScreenshotRounds(props: {runs: ImplementationRun[]}) {
  const rounds = createMemo(() => props.runs.flatMap(run => [
    ...(run.evidence.screenshots?.length ? [{id: run.id, runId: run.id, submittedAt: run.createdAt, screenshots: run.evidence.screenshots}] : []),
    ...(run.evidence.screenshotRounds || []),
  ] as ScreenshotRound[]).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt)));
  const [selected, setSelected] = createSignal('');
  const index = () => Math.max(0, rounds().findIndex(round => round.id === selected()));
  const round = () => rounds()[index()];
  const latest = createMemo(() => rounds().at(-1)?.id || '');
  createEffect(() => {setSelected(latest());});
  const move = (direction: number) => setSelected(rounds()[index() + direction].id);
  return <Show when={round()}><section class="screenshot-rounds" aria-label="Screenshot rounds">
    <header><strong>Screenshot rounds</strong><nav aria-label="Screenshot round navigation">
      <button type="button" aria-label="Previous screenshot round" disabled={index() === 0} onClick={() => move(-1)}>‹</button>
      <span role="status">Round {index() + 1} of {rounds().length}</span>
      <button type="button" aria-label="Next screenshot round" disabled={index() === rounds().length - 1} onClick={() => move(1)}>›</button>
    </nav></header>
    <p class="muted">{new Date(round()!.submittedAt).toLocaleString()} · Independent of the selected summary</p>
    <Show when={round()!.screenshots.length} fallback={<p>No screenshots captured. {round()!.reason}</p>}>
      <ReviewScreenshots runId={round()!.runId} screenshots={round()!.screenshots}/>
    </Show>
  </section></Show>;
}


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
