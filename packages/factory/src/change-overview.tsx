import {createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX} from 'solid-js';
import {marked} from 'marked';
import DOMPurify from 'dompurify';
import mermaid from 'mermaid';
import {diffStat} from './diff-ranges';
import type {ChangeOverview} from './model';
import {shortDirectory, weaknessPrompt} from './change-overview-text';

export type DiffFile = {path: string; oldPath: string; status: string; patch: string};
export type Jump = (file: string, side?: string, line?: number) => void;
export const markdown = (text: string) => DOMPurify.sanitize(marked.parse(text, {async: false}), {USE_PROFILES: {html: true}});
/** One line of inline Markdown (code spans, emphasis) for names and titles. */
const inline = (text: string) => DOMPurify.sanitize(marked.parseInline(text, {async: false}), {USE_PROFILES: {html: true}});

mermaid.initialize({startOnLoad: false, securityLevel: 'strict', theme: 'dark', themeVariables: {fontSize: '12px', fontFamily: 'Inter, sans-serif'}, htmlLabels: false, flowchart: {htmlLabels: false}, suppressErrorRendering: true});
export function Diagram(props: {code: string; label?: string}) {
  const [svg, setSvg] = createSignal(''), [error, setError] = createSignal(false);
  createEffect(() => {
    const code = props.code.replace(/^(\s*(?:flowchart|graph))\s+(LR|RL)\b/, '$1 TB'); let current = true; setSvg(''); setError(false);
    void mermaid.render('change-' + crypto.randomUUID(), code).then(result => {
      if (current) setSvg(DOMPurify.sanitize(result.svg, {USE_PROFILES: {svg: true, svgFilters: true}}));
    }).catch(() => {if (current) setError(true);});
    onCleanup(() => {current = false;});
  });
  return <div class="change-diagram" aria-label={props.label || 'Diagram'}><Show when={!error()} fallback={<><p>Diagram could not be rendered.</p><pre>{props.code}</pre></>}><Show when={svg()} fallback={<p class="muted">Rendering diagram…</p>}><div innerHTML={svg()}/></Show></Show></div>;
}

const sum = (files: (DiffFile | undefined)[]) => files.reduce((total, file) => {
  const stat = file ? diffStat(file.patch) : {added: 0, removed: 0};
  return {added: total.added + stat.added, removed: total.removed + stat.removed};
}, {added: 0, removed: 0});
function Stat(props: {added: number; removed: number}) {
  return <span class="file-stat" aria-label={`${props.added} added, ${props.removed} removed`}><span class="passed">+{props.added}</span><span class="failed">−{props.removed}</span></span>;
}

/** A changed file: status, truncated directory, file name, optional line and +/- counts; opens the diff. */
export function FileRef(props: {path: string; line?: number | null; files: DiffFile[]; jump: Jump}) {
  const file = () => props.files.find(item => item.path === props.path);
  const stat = () => sum([file()]);
  return <button type="button" class="file-ref" title={props.path + (props.line ? `:${props.line}` : '')} onClick={() => props.jump(props.path, props.line ? 'new' : undefined, props.line ?? undefined)}>
    <Show when={file()}>{value => <span class={`file-status file-status--${value().status[0]}`}>{value().status[0]}</span>}</Show>
    <span class="file-dir">{shortDirectory(props.path)}</span><span class="file-name">{props.path.split('/').at(-1)}{props.line ? `:${props.line}` : ''}</span>
    <Show when={file()}><Stat {...stat()}/></Show>
  </button>;
}

function Section(props: {title: string; count?: number; children: JSX.Element}) {
  return <details class="overview-section" open>
    <summary><h3>{props.title}</h3><Show when={props.count !== undefined}><span class="overview-count">{props.count}</span></Show></summary>
    <div class="overview-body">{props.children}</div>
  </details>;
}
export {Section as OverviewSection};

const changeNames = {added: 'Added', changed: 'Changed', removed: 'Removed'} as const;
export function Overview(props: {value: ChangeOverview; files: DiffFile[]; jump: Jump}) {
  const v = () => props.value;
  return <div class="change-overview">
    <div class="review-prose overview-summary" innerHTML={markdown(v().summary)}/>
    <Section title="System Components & Workflows" count={v().components.length}>
      <For each={(['added', 'changed', 'removed'] as const).filter(change => v().components.some(item => item.change === change))}>{change => <>
        <h4 class="overview-group">{changeNames[change]}</h4>
        <For each={v().components.filter(item => item.change === change)}>{item => <article class="overview-item">
          <header><strong innerHTML={inline(item.name)}/><span class={`overview-badge overview-badge--${item.kind}`}>{item.kind === 'thread' ? 'Code thread' : 'Component'}</span></header>
          <div class="review-prose" innerHTML={markdown(item.body)}/>
          <Show when={item.diagram}>{code => <Diagram code={code()} label={`${item.name} diagram`}/>}</Show>
          <Show when={item.files.length}><div class="file-refs"><For each={item.files}>{file => <FileRef path={file} files={props.files} jump={props.jump}/>}</For></div></Show>
        </article>}</For>
      </>}</For>
    </Section>
    <Section title="Files changed" count={v().fileOrder.length}>
      <div class="overview-files"><For each={v().files}>{row => <Show when={row.paths.length > 1} fallback={<div class="overview-file"><FileRef path={row.paths[0]} files={props.files} jump={props.jump}/><span>{row.summary}</span></div>}>
        <details class="overview-file overview-file--group">
          <summary><span class="file-ref file-ref--group"><span class="file-name" innerHTML={inline(row.label || '')}/><span class="file-dir">{row.paths.length} files</span><Stat {...sum(row.paths.map(path => props.files.find(file => file.path === path)))}/></span><span>{row.summary}</span></summary>
          <div class="file-refs"><For each={row.paths}>{file => <FileRef path={file} files={props.files} jump={props.jump}/>}</For></div>
        </details>
      </Show>}</For></div>
    </Section>
    <Section title="Platform APIs" count={v().platformApis.length}>
      <Show when={v().platformApis.length} fallback={<p class="muted">No platform API changes.</p>}>
        <For each={v().platformApis}>{api => <article class="overview-item">
          <header><strong innerHTML={inline(api.name)}/><span class="overview-badge">{api.status}</span><Show when={api.kind === 'implicit'}><span class="overview-badge">implicit contract</span></Show><Show when={api.breaking}><span class="overview-badge overview-badge--breaking">breaking</span></Show></header>
          <Show when={api.entry}><code class="overview-entry">{api.entry}</code></Show>
          <div class="review-prose" innerHTML={markdown(api.body)}/>
        </article>}</For>
      </Show>
    </Section>
    <Section title="Potential weaknesses" count={v().weaknesses.length}>
      <Weaknesses items={v().weaknesses} files={props.files} jump={props.jump}/>
    </Section>
    <Section title="Verification"><div class="review-prose" innerHTML={markdown(v().verification)}/></Section>
  </div>;
}

type Weakness = ChangeOverview['weaknesses'][number];
function Weaknesses(props: {items: Weakness[]; files: DiffFile[]; jump: Jump}) {
  const [selected, setSelected] = createSignal<Set<number>>(new Set()), [copied, setCopied] = createSignal('');
  const count = () => selected().size, all = () => props.items.length > 0 && count() === props.items.length;
  const toggle = (index: number) => setSelected(previous => {const next = new Set(previous); if (!next.delete(index)) next.add(index); return next;});
  let master!: HTMLInputElement;
  createEffect(() => {master.indeterminate = count() > 0 && !all();});
  async function copy() {
    const chosen = props.items.filter((_, index) => selected().has(index));
    try {await navigator.clipboard.writeText(weaknessPrompt(chosen)); setCopied(`Copied ${chosen.length}`);}
    catch {setCopied('Copy failed');}
    setTimeout(() => setCopied(''), 2000);
  }
  const groups = createMemo(() => (['defect', 'risk'] as const).map(kind => ({kind, rows: props.items.map((item, index) => ({item, index})).filter(row => row.item.kind === kind)})).filter(group => group.rows.length));
  return <Show when={props.items.length} fallback={<p class="muted">No weaknesses reported.</p>}>
    <div class="weakness-toolbar">
      <label><input ref={master} type="checkbox" checked={all()} aria-label="Select all weaknesses" onChange={() => setSelected(all() ? new Set<number>() : new Set(props.items.map((_, index) => index)))}/>{count() ? `${count()} selected` : 'Select all'}</label>
      <button type="button" class="button" disabled={!count()} onClick={() => void copy()}>{copied() || 'Copy for agent'}</button>
    </div>
    <For each={groups()}>{group => <>
      <h4 class="overview-group">{group.kind === 'defect' ? 'Defects' : 'Risks'}</h4>
      <For each={group.rows}>{row => <article class="overview-item weakness" classList={{selected: selected().has(row.index)}}>
        <header><label><input type="checkbox" checked={selected().has(row.index)} onChange={() => toggle(row.index)}/><strong innerHTML={inline(row.item.title)}/></label></header>
        <div class="review-prose" innerHTML={markdown(row.item.body)}/>
        <Show when={row.item.references.length}><div class="file-refs"><For each={row.item.references}>{ref => <FileRef path={ref.path} line={ref.line} files={props.files} jump={props.jump}/>}</For></div></Show>
      </article>}</For>
    </>}</For>
  </Show>;
}
