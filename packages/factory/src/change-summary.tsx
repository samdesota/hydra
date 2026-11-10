import {ReviewScreenshots} from './review-screenshots';
import {ChangeActions} from './change-actions';
import {MergeChanges} from './merge-changes';
import {patchLines, diffRange} from './diff-ranges';
import {highlightPatch} from './diff-highlight';
import {DiffRow} from './diff-row';
import {createMemo, createResource, createSignal, createEffect, onCleanup, Show, For} from 'solid-js';
import {marked} from 'marked';
import DOMPurify from 'dompurify';
import mermaid from 'mermaid';
import type {Connection} from './client';
import type {Review, ImplementationRun} from './model';
import {sessionAction} from './terminal';
import './change-summary.css';
type DiffFile = {path: string; oldPath: string; status: string; patch: string};
type Diff = {stale?: boolean; comparison?: string; files: DiffFile[]; raw: string};
const markdown = (text: string) => DOMPurify.sanitize(marked.parse(text, {async: false}), {USE_PROFILES: {html: true}});
mermaid.initialize({startOnLoad: false, securityLevel: 'strict', theme: 'dark', themeVariables: {fontSize: '12px', fontFamily: 'Inter, sans-serif'}, htmlLabels: false, flowchart: {htmlLabels: false}, suppressErrorRendering: true});
function Diagram(props: {code: string}) {
  const [svg, setSvg] = createSignal(''), [error, setError] = createSignal(false);
  createEffect(() => {
    const code = props.code.replace(/^(\s*(?:flowchart|graph))\s+(LR|RL)\b/, '$1 TB'); let current = true; setSvg(''); setError(false);
    void mermaid.render('change-' + crypto.randomUUID(), code).then(result => {
      if (current) setSvg(DOMPurify.sanitize(result.svg, {USE_PROFILES: {svg: true, svgFilters: true}}));
    }).catch(() => {if (current) setError(true);});
    onCleanup(() => {current = false;});
  });
  return <div class="change-diagram" aria-label="Overall change diagram"><Show when={!error()} fallback={<><p>Diagram could not be rendered.</p><pre>{props.code}</pre></>}><Show when={svg()} fallback={<p class="muted">Rendering diagram…</p>}><div innerHTML={svg()}/></Show></Show></div>;
}
export function ChangeSummary(props: {connection: Connection; runs: ImplementationRun[]; reviews: Review[]}) {
  const [selected, setSelected] = createSignal(''), [view, setView] = createSignal('walkthrough'), [error, setError] = createSignal(''), [busy, setBusy] = createSignal(false);
  const run = () => props.runs.find(row => row.id === selected()) || props.runs.at(-1);
  const review = () => props.reviews.find(row => row.id === run()?.id);
  const content = () => review()?.content;
  const [savedDiff] = createResource(() => review()?.id, async id => {
    const response = await fetch(`/api/reviews/${id}/diff`, {headers: {'x-factory-token': props.connection.token}});
    if (!response.ok) throw new Error('Could not load this revision’s diff.');
    return response.json() as Promise<Diff>;
  });
  const [showSaved, setShowSaved] = createSignal(false);
  const isLive = () => view() === 'diff' && !showSaved() && run()?.id === props.runs.at(-1)?.id && !run()?.evidence.merge;
  const [liveDiff, {refetch}] = createResource(() => isLive() ? run()?.id : undefined, async id => {
    const response = await fetch(`/api/reviews/${id}/live-diff`, {headers: {'x-factory-token': props.connection.token}});
    if (!response.ok) throw new Error('Could not refresh the current diff.');
    return response.json() as Promise<Diff>;
  });
  createEffect(() => {
    if (!isLive()) return;
    const timer = setInterval(() => {if (!liveDiff.loading && document.visibilityState === 'visible') void refetch();}, 5000);
    onCleanup(() => clearInterval(timer));
  });
  const diff = () => isLive() ? liveDiff() : savedDiff();
  const diffError = () => isLive() ? liveDiff.error : savedDiff.error;
  const ordered = createMemo(() => {
    const files = diff()?.files || [], order = content()?.fileOrder || [];
    const paths = [...order, ...files.map(file => file.path).filter(name => !order.includes(name))];
    return paths.map(name => files.find(file => file.path === name)).filter((file): file is DiffFile => !!file);
  });
  const elements = new Map<string, HTMLElement>();
  function jump(file: string, side?: string, line?: number) {
    if (side) setShowSaved(true);
    setView('diff'); requestAnimationFrame(() => {
      const target = elements.get(`${file}:${side}:${line}`) || elements.get(file);
      target?.scrollIntoView({block: 'start'}); target?.focus({preventScroll: true});
    });
  }
  async function retry() {
    setBusy(true); setError('');
    try {await sessionAction(props.connection, `/api/reviews/${review()!.id}/retry`, {});}
    catch (error) {setError(String(error));} finally {setBusy(false);}
  }
  async function refresh() {
    setBusy(true); setError('');
    try {await sessionAction(props.connection, `/api/reviews/${review()!.id}/refresh`, {}); setSelected('');}
    catch (error) {setError(String(error));} finally {setBusy(false);}
  }
  function download() {
    const blob = new Blob([diff()?.raw || ''], {type: 'text/plain'}), url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = `factory-${run()?.id}.patch`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section class="change-summary" aria-label="Change summary">
    <div class="change-toolbar"><div class="description-tabs"><button type="button" aria-pressed={view() === 'walkthrough'} onClick={() => setView('walkthrough')}>Walkthrough</button><button type="button" aria-pressed={view() === 'diff'} onClick={() => {setShowSaved(false); setView('diff');}}>Diff <Show when={diff()}>{diff()?.files.length}</Show></button></div><select aria-label="Review revision" value={run()?.id || ''} onChange={event => setSelected(event.currentTarget.value)}><For each={props.runs}>{(row, index) => <option value={row.id}>Revision {index() + 1}</option>}</For></select><Show when={props.runs.at(-1)}>{latest => <ChangeActions connection={props.connection} runId={latest().id}/>}</Show><Show when={review()} keyed>{row => <MergeChanges connection={props.connection} run={run()!} review={row} latest={run()?.id === props.runs.at(-1)?.id}/>}</Show></div>
    <div class="change-scroll">
      <Show when={run()} fallback={<p class="muted">Run /implement in a session to create a change summary.</p>}>
        <Show when={(savedDiff() && savedDiff()?.comparison !== 'merge-base' && !run()?.evidence.merge) || (isLive() && liveDiff()?.stale) || review()?.stale || (run() && run()?.id !== props.runs.at(-1)?.id)}><div class="review-notice"><p>Change summary outdated</p><Show when={run()?.id === props.runs.at(-1)?.id && !run()?.evidence.merge}><button type="button" class="button" disabled={busy() || ['queued', 'generating'].includes(review()?.state || '')} onClick={refresh}>{busy() ? 'Updating…' : 'Update summary'}</button></Show></div></Show>
        <Show when={['queued', 'generating'].includes(review()?.state || '')}><p class="review-progress" role="status"><span class="review-spinner"/>Generating independent walkthrough… You can keep working elsewhere.</p></Show>
        <Show when={!review()}><p role="status">{run()?.state === 'implementing' ? 'Implementation in progress. The summary will appear after the completion hook runs.' : run()?.error || 'Waiting for the completion hook…'}</p></Show>
        <Show when={review()?.state === 'failed'}><div class="review-notice" role="alert"><p>{review()?.error}</p><button type="button" class="button" disabled={busy()} onClick={retry}>Retry walkthrough</button></div></Show>
        <Show when={error()}><p role="alert">{error()}</p></Show>
        <Show when={view() === 'walkthrough'}>
          <Show when={run()?.evidence.screenshots?.length}><ReviewScreenshots runId={run()!.id} screenshots={run()!.evidence.screenshots!}/></Show>
          <Show when={content()}>{value => <>
            <Diagram code={value().diagram}/><div class="review-prose" innerHTML={markdown(value().summary)}/>
            <For each={value().sections}>{section => <section class="walkthrough-section"><h3>{section.title}</h3><div class="review-prose" innerHTML={markdown(section.body)}/><div class="inline-diff-ranges"><For each={section.references}>{ref => {
              const patch = () => savedDiff()?.files.find(file => file.path === ref.path)?.patch || '';
              const excerpt = () => diffRange(patch(), ref.side, ref.line, ref.endLine ?? ref.line);
              const tokens = createMemo(() => excerpt().length ? highlightPatch(ref.path, patch()) : null);
              return <div class="inline-diff"><button type="button" class="inline-diff-heading" onClick={() => jump(ref.path, ref.side, ref.line)}><span>{ref.path}:{ref.line}{ref.endLine && ref.endLine !== ref.line ? `–${ref.endLine}` : ''}{ref.side === 'old' ? ' (before)' : ''}</span><span>View full diff ↗</span></button><Show when={excerpt().length} fallback={<p class="muted">{savedDiff.loading ? 'Loading diff excerpt…' : 'No excerpt available here. Open the full diff.'}</p>}><div class="diff-code" aria-label={`Diff excerpt for ${ref.path}`}><For each={excerpt()}>{line => <DiffRow line={line} tokens={tokens()}/>}</For></div></Show></div>;
            }}</For></div></section>}</For>
            <h3>Verification</h3><div class="review-prose" innerHTML={markdown(value().verification)}/>
            <Show when={value().gaps.length}><h3>Remaining gaps</h3><ul><For each={value().gaps}>{gap => <li>{gap}</li>}</For></ul></Show>
          </>}</Show>
          <Show when={run()?.evidence.checks}><h3>Recorded checks</h3><Show when={run()?.evidence.checks?.length} fallback={<p class="muted">No checks were recorded.</p>}><For each={run()?.evidence.checks}>{check => <details class="recorded-check"><summary><span classList={{passed: check.exitCode === 0, failed: check.exitCode !== 0}}>{check.exitCode === 0 ? 'Passed' : `Failed (${check.exitCode})`}</span><code>{check.command.join(' ')}</code></summary><pre>{check.output || '(No output)'}{check.truncated ? '\n[Output truncated]' : ''}</pre></details>}</For></Show></Show>
        </Show>
        <Show when={view() === 'diff'}>
          <Show when={!diffError()} fallback={<p role="alert">Could not load diff. Reopen this tab to retry.</p>}><Show when={diff()} fallback={<p class="muted">Loading diff…</p>}>
            <div class="diff-actions"><span class="muted">{isLive() ? 'Current worktree · refreshes every 5 seconds' : 'Saved diff for this walkthrough'}</span><button type="button" class="text-button" onClick={download}>Download patch</button></div>
            <Show when={ordered().length} fallback={<p>No file changes in this revision.</p>}><nav class="diff-files" aria-label="Changed files"><For each={ordered()}>{file => <button type="button" onClick={() => jump(file.path)}>{file.path}</button>}</For></nav></Show>
            <For each={ordered()}>{file => {
              const tokens = createMemo(() => highlightPatch(file.path, file.patch));
              return <section class="diff-file" tabindex="-1" ref={element => elements.set(file.path, element)}><h3>{file.status[0]} · {file.oldPath !== file.path ? `${file.oldPath} → ` : ''}{file.path}</h3><div class="diff-code"><For each={patchLines(file.patch)}>{line => <DiffRow line={line} tokens={tokens()} focusable ref={element => {if (line.old) elements.set(`${file.path}:old:${line.old}`, element); if (line.new) elements.set(`${file.path}:new:${line.new}`, element);}}/>}</For></div></section>;
            }}</For>
          </Show></Show>
        </Show>
      </Show>
    </div>
  </section>;
}
