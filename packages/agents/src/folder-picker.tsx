import {For, Show, createSignal, onCleanup, onMount} from 'solid-js';
import {Icon} from '../../browser/ui/design-system/icons';
import {api} from './client';
type FolderPage = {path: string; parent: string; home: string; children: string[]; total: number};
export function FolderPicker(props: {choose: (path: string) => void; close: () => void}) {
  const [page, setPage] = createSignal<FolderPage>(), [query, setQuery] = createSignal('');
  const [active, setActive] = createSignal(0), [loading, setLoading] = createSignal(true), [error, setError] = createSignal('');
  let dialog!: HTMLDialogElement, input!: HTMLInputElement, generation = 0;
  const displayPath = () => {
    const p = page(); if (!p) return '~';
    return p.path === p.home ? '~' : p.path.startsWith(p.home + '/') ? '~' + p.path.slice(p.home.length) : p.path;
  };
  const rows = () => {
    const p = page(); if (!p) return [];
    return [...(query() ? [] : [{name: 'Use this folder', path: p.path, current: true}]),
      ...p.children.map(name => ({name, path: p.path.replace(/\/$/, '') + '/' + name, current: false}))];
  };
  const selected = () => rows()[active()];
  async function load(path: string, filter = '') {
    const request = ++generation; setLoading(true); setError(''); setActive(0);
    try {
      const result = await api<FolderPage>(`/folders?path=${encodeURIComponent(path)}&q=${encodeURIComponent(filter)}`);
      if (request === generation) setPage(result);
    } catch (error) {if (request === generation) setError(String(error));}
    finally {if (request === generation) setLoading(false);}
  }
  function navigate(path: string) {setQuery(''); void load(path); input.focus();}
  function choose() {if (!loading() && !error() && selected()) props.choose(selected()!.path);}
  function move(delta: number) {
    setActive(index => Math.max(0, Math.min(rows().length - 1, index + delta)));
    dialog.querySelector(`#folder-result-${active()}`)?.scrollIntoView({block: 'nearest'});
  }
  function key(event: KeyboardEvent) {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      if (loading() || error()) return;
      if (event.key === 'ArrowDown') move(1);
      if (event.key === 'ArrowUp') move(-1);
      if (event.key === 'ArrowRight' && selected() && !selected()!.current) navigate(selected()!.path);
      if (event.key === 'ArrowLeft' && page()) navigate(page()!.parent);
      if (event.key === 'Enter') choose();
    } else if (event.key === 'Backspace' && !query() && page() && !loading()) {
      event.preventDefault(); navigate(page()!.parent);
    }
  }
  onMount(() => {dialog.showModal(); input.focus(); void load('');});
  onCleanup(() => {generation++; dialog.close();});
  return <dialog class="folder-picker" ref={dialog} aria-labelledby="folder-picker-title" onCancel={event => {event.preventDefault(); props.close();}}>
    <div class="picker-heading"><div><h2 id="folder-picker-title">Choose a folder</h2><p>Find your workspace</p></div><button type="button" class="picker-icon-button" aria-label="Close folder browser" onClick={props.close}><Icon name="close" size={16}/></button></div>
    <div class="picker-location"><button type="button" title="Home folder" aria-label="Home folder" onClick={() => navigate('')}><Icon name="folder" size={15}/><span>~</span></button><span class="picker-path" title={page()?.path}>{displayPath()}</span><button type="button" class="picker-icon-button" aria-label="Parent folder" disabled={loading() || !page() || page()?.parent === page()?.path} onClick={() => navigate(page()!.parent)}><Icon name="arrow" class="point-up" size={15}/></button></div>
    <div class="picker-search"><Icon name="search" size={16}/><input ref={input} role="combobox" aria-label="Search folders" aria-autocomplete="list" aria-expanded="true" aria-controls="folder-results" aria-activedescendant={!loading() && selected() ? `folder-result-${active()}` : undefined} placeholder="Type to find a folder…" autocomplete="off" spellcheck={false} value={query()} onKeyDown={key} onInput={event => {setQuery(event.currentTarget.value); void load(page()?.path || '', query());}}/><Show when={query()}><button type="button" class="picker-icon-button" aria-label="Clear folder search" onClick={() => {setQuery(''); void load(page()?.path || ''); input.focus();}}><Icon name="close" size={13}/></button></Show></div>
    <div class="picker-results" id="folder-results" role="listbox" aria-label="Folders" aria-busy={loading()}>
      <Show when={!loading() && !error()} fallback={<p class="picker-empty" role="status">{error() || 'Loading folders…'}</p>}>
        <For each={rows()}>{(row, index) => <div role="option" id={`folder-result-${index()}`} aria-selected={active() === index()} class="picker-row" onMouseMove={() => setActive(index())} onMouseDown={event => event.preventDefault()} onClick={() => row.current ? props.choose(row.path) : navigate(row.path)}>
          <Icon name={row.current ? 'check' : 'folder'} size={16}/><span>{row.name}</span><Show when={row.current}><small>{displayPath()}</small></Show><Show when={!row.current}><Icon name="chevron" size={13}/></Show>
        </div>}</For>
        <Show when={!rows().length}><p class="picker-empty">No folders match “{query()}”</p></Show>
      </Show>
    </div>
    <div class="picker-footer"><div class="picker-keys"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>←</kbd> parent</span><span><kbd>→</kbd> inside</span></div><button type="button" class="picker-choose" disabled={loading() || !!error() || !selected()} onClick={choose}>Use folder <kbd>↵</kbd></button></div>
    <Show when={page() && page()!.total > page()!.children.length}><p class="picker-limit">Showing {page()!.children.length} of {page()!.total} folders. Type to narrow the list.</p></Show>
  </dialog>;
}
