import {createSignal, onCleanup, Show, For} from 'solid-js';
import type {Connection} from './client';
import type {ImplementationRun, Review} from './model';
import {sessionAction} from './terminal';
type Preview = {summaryOutdated?: boolean; token: string; dirty: boolean; message: string; warning: string; files: string[]; patch: string; truncated: boolean; retry: boolean; branch: string; pushed?: boolean; includesEarlierChanges?: boolean};
export function MergeChanges(props: {connection: Connection; run: ImplementationRun; review: Review; latest: boolean}) {
  let dialog!: HTMLDialogElement;
  const [preview, setPreview] = createSignal<Preview>(), [message, setMessage] = createSignal('');
  const [busy, setBusy] = createSignal(false), [error, setError] = createSignal(''), [success, setSuccess] = createSignal(false);
  let alive = true;
  onCleanup(() => {alive = false; dialog?.close();});
  const pushed = () => success() || props.run.evidence.merge?.state === 'pushed';
  async function prepare() {
    setBusy(true); setError(''); setPreview(undefined); dialog.showModal();
    try {
      const result = await sessionAction(props.connection, `/api/reviews/${props.review.id}/prepare-merge`, {}) as Preview;
      if (!alive) return;
      if (result.pushed) {setSuccess(true); dialog.close(); return;}
      setPreview(result); setMessage(result.message);
    } catch (error) {if (alive) setError((error as Error).message);} finally {if (alive) setBusy(false);}
  }
  async function merge() {
    const current = preview(); if (!current) return;
    setBusy(true); setError('');
    try {
      await sessionAction(props.connection, `/api/reviews/${props.review.id}/merge`, {token: current.token, message: message()});
      if (alive) {setSuccess(true); dialog.close();}
    } catch (error) {if (alive) {setError((error as Error).message); setPreview(undefined);}}
    finally {if (alive) setBusy(false);}
  }
  return <div class="merge-control">
    <Show when={!pushed()} fallback={<span class="passed" role="status">Merged to origin/main</span>}>
      <button type="button" class="button" title={!props.latest ? 'Select the latest revision to merge.' : 'Merge and push current changes to origin/main'} disabled={busy() || !props.latest || !['ready', 'failed'].includes(props.review.state)} onClick={prepare}>{props.run.evidence.merge?.state === 'pending' ? 'Retry push' : 'Merge changes'}</button>
    </Show>
    <dialog ref={dialog} class="merge-dialog" aria-labelledby="merge-title" onCancel={event => {if (busy()) event.preventDefault();}}>
      <h2 id="merge-title">{preview()?.retry ? 'Push merge to origin/main' : 'Merge changes into main'}</h2>
      <Show when={busy()}><p class="review-progress" role="status"><span class="review-spinner"/>{preview() ? 'Merging and pushing…' : 'Preparing merge and commit message…'}</p></Show>
      <Show when={error()}><p class="review-notice" role="alert">{error()}</p></Show>
      <Show when={preview()}>{value => <>
        <p>{value().retry ? 'The merge is saved locally. Retry pushing it to origin/main.' : `Merge ${value().branch} into the latest origin/main, then push.`}</p>
        <Show when={value().summaryOutdated}><p class="review-notice" role="alert">The change summary is outdated or unavailable. This merge includes the current worktree changes, which the walkthrough may not describe. Review the current diff below before merging.</p></Show>
        <Show when={value().dirty} fallback={<p class="muted">{value().retry ? 'No new commit is needed.' : 'The worktree is clean. Its existing commits will be merged.'}</p>}>
          <p>All uncommitted worktree changes will be committed first.</p>
          <label for="merge-message">Commit message</label>
          <textarea id="merge-message" value={message()} onInput={event => setMessage(event.currentTarget.value)} disabled={busy()} rows={5} maxLength={10000}/>
          <Show when={value().warning}><p class="review-notice">{value().warning}</p></Show>
        </Show>
        <Show when={value().includesEarlierChanges}><p class="review-notice">This merge also includes earlier branch or inherited worktree changes beyond this summary. Review the full branch diff below.</p></Show>
        <details open={value().summaryOutdated}><summary>Review all branch changes ({value().files.length} {value().files.length === 1 ? 'file' : 'files'})</summary>
          <p class="muted">Includes inherited worktree changes and earlier commits, which may extend beyond this summary.</p>
          <ul><For each={value().files}>{file => <li>{file}</li>}</For></ul><pre>{value().patch || 'No file changes.'}</pre>
          <Show when={value().truncated}><p class="review-notice">The diff preview is truncated. Inspect the task branch for the complete diff.</p></Show>
        </details>
        <p class="muted">Conflicts stop the merge. The task moves to Done after the push succeeds.</p>
      </>}</Show>
      <div class="merge-actions"><button type="button" class="button" disabled={busy()} onClick={() => dialog.close()}>Cancel</button>
        <Show when={preview()}><button type="button" class="button primary" disabled={busy() || (!!preview()?.dirty && !message().trim())} onClick={merge}>{preview()?.retry ? 'Push to origin/main' : preview()?.dirty ? 'Commit, merge and push' : 'Merge and push'}</button></Show>
      </div>
    </dialog>
  </div>;
}
