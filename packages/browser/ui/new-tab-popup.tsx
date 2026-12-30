import {For, Show, createEffect, createMemo, createSignal, onCleanup, onMount} from 'solid-js';
import {api} from '../../agents/src/client';
import {FolderControls} from '../../agents/src/folder-controls';
import {FolderPicker} from '../../agents/src/folder-picker';
import {ComposerBar} from '../../agents/src/composer-bar';
import {AccountsDialog} from '../../agents/src/accounts';
import {integrationsAvailable} from '../../agents/src/integrations';
import {ProviderHelp} from '../../agents/src/provider-help';
import {ComposerAttachmentList, attachmentEvents, composerAttachments} from '../../agents/src/attachments';
import {readApprovalPreference, writeApprovalPreference} from '../../agents/src/approval-preference';
import type {ApprovalModeValue} from '../../agents/src/approval-mode';
import type {Session} from '../../agents/src/types';
import {ModelEffortSelect, effortFor, rememberEffort} from '../../agents/src/effort';
import {fetchAgentModelPreference, fetchProviders, preferredEffort, preferredModel, readCachedProviders, type AgentModelPreference} from '../../agents/src/providers';
import type {ParentTabChoice} from './parent-tab-control';
import {MenuSelect} from './design-system/menu-select';
import {Icon, IconButton} from './design-system';
import {TabIcon} from './tab-icon';
import {actionIcons, storedFaviconUrl} from './tab-icon-spec';
import {bundledIntegrations} from '../../integrations/src/bundled';
import type {IntegrationLauncherResult} from '../../integrations/src/registry';
import {folderMention, latestFolders, launcherResults, type LauncherApp, type LauncherResult, type Suggestion} from './new-tab-model';

export type LaunchPlacement = 'tab' | 'pinned' | 'floating';
const basename = (path: string) => path.split('/').filter(Boolean).at(-1) || path;
export function NewTabPopup(props: {
  chooseCurrentParent: () => void;
  /** The current group's parent tab, offered as "New subtab" in the placement menu. */
  currentParent?: ParentTabChoice;
  parents: ParentTabChoice[]; parent: string | null; setParent: (id: string | null) => void;
  search: (query: string) => Promise<Suggestion[]>;
  navigate: (url: string, title?: string) => Promise<unknown>;
  whiteboard: () => Promise<unknown>;
  apps: LauncherApp[];
  manageApps: () => void;
  agent: (id: string) => Promise<unknown>;
  // Launcher rows contributed by installed modules, matched against the query.
  contributions?: (query: string) => IntegrationLauncherResult[];
  close: () => void;
  /** Where results open: a new tab (default), or a floating window pinned to `target` or over every tab. */
  placement?: {value: LaunchPlacement; target?: string; set: (value: LaunchPlacement) => void};
}) {
  const [query, setQuery] = createSignal(''), [caret, setCaret] = createSignal(0);
  const [searchLabel, setSearchLabel] = createSignal('Search the web');
  const [suggestions, setSuggestions] = createSignal<Suggestion[]>([]), [integrationResults, setIntegrationResults] = createSignal<IntegrationLauncherResult[]>([]), [active, setActive] = createSignal('');
  // Cached models show at once and are replaced when discovery finishes.
  const cachedProviders = readCachedProviders();
  const [providers, setProviders] = createSignal(cachedProviders), [model, setModel] = createSignal(preferredModel(cachedProviders));
  const [modelPreference, setModelPreference] = createSignal<AgentModelPreference | null>(null);
  const [folders, setFolders] = createSignal<string[]>([]), [recent, setRecent] = createSignal<Session[]>([]);
  const [browse, setBrowse] = createSignal(false), [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal(''), [searchError, setSearchError] = createSignal('');
  const [loading, setLoading] = createSignal(true), [searching, setSearching] = createSignal(false);
  const [approvalMode, setApprovalMode] = createSignal<ApprovalModeValue>(readApprovalPreference());
  const offerIntegrations = integrationsAvailable();
  const [connectionIds, setConnectionIds] = createSignal<string[]>([]), [integrations, setIntegrations] = createSignal(false);
  const attachments = composerAttachments(message => setError(message));
  const drop = attachmentEvents(attachments, busy);
  let dialog!: HTMLDialogElement, input!: HTMLTextAreaElement;
  let generation = 0, disposed = false, foldersTouched = false, modelTouched = false;
  let requestId = crypto.randomUUID(), previousAttempt = '', createdSession: Session | undefined;
  const sessionId = crypto.randomUUID();
  const choices = () => providers().flatMap(p => p.models.map(m => ({...m, provider: p.id, key: JSON.stringify([p.id, m.id])})));
  const selectedModel = () => choices().find(m => m.key === model());
  // The remembered effort, narrowed to what the selected model supports.
  const [wantedEffort, setWantedEffort] = createSignal('');
  let effortTouched = false;
  const effort = () => effortFor(selectedModel(), wantedEffort());
  // Follow the saved preference until the user picks a model here.
  const applyPreferredModel = () => {if (!modelTouched || !selectedModel()) setModel(preferredModel(providers(), modelPreference())); if (!effortTouched) setWantedEffort(preferredEffort(providers(), modelPreference()));};
  const mention = () => folderMention(query(), caret());
  const recentFolders = () => [...new Set(recent().flatMap(s => s.folders))].filter(f => !folders().includes(f));
  const matchingFolders = () => recentFolders().filter(f => f.toLowerCase().includes(mention()?.query.toLowerCase() || ''));
  const rows = createMemo(() => launcherResults(query(), suggestions(), integrationResults(), searchLabel(), props.apps));
  const ids = () => mention() ? [...matchingFolders().map(f => `folder:${f}`), 'browse'] : rows().map(r => r.id);
  const selected = () => ids().includes(active()) ? active() : ids()[0];
  createEffect(() => {
    const text = query().trim(), request = ++generation;
    setSuggestions([]); setIntegrationResults([]); setSearchError(''); setSearching(true); setActive('');
    const timer = setTimeout(() => {
      void Promise.allSettled([props.search(text), bundledIntegrations.searchLauncher(text)]).then(([native, integrations]) => {
        if (disposed || request !== generation) return;
        if (native.status === 'fulfilled') {
          setSuggestions(native.value);
          const search = native.value.find(row => row.kind === 'search');
          if (text && search?.title.endsWith(`: ${text}`)) setSearchLabel(search.title.slice(0, -text.length - 2));
        } else setSearchError(String(native.reason));
        const contributed = (() => {try {return props.contributions?.(text) ?? [];} catch {return [];}})();
        setIntegrationResults([...contributed, ...(integrations.status === 'fulfilled' ? integrations.value : [])]);
        setSearching(false);
      });
    }, 120);
    onCleanup(() => clearTimeout(timer));
  });
  async function load(refresh = false) {
    setLoading(true); setError('');
    void fetchAgentModelPreference().then(value => {if (!disposed) {setModelPreference(value); applyPreferredModel();}}, () => {});
    const [providerResult, sessionResult] = await Promise.allSettled([fetchProviders({refresh}), api<Session[]>('/sessions')]);
    if (disposed) return;
    if (providerResult.status === 'fulfilled') {
      setProviders(providerResult.value);
      applyPreferredModel();
    } else setError(String(providerResult.reason));
    if (sessionResult.status === 'fulfilled') {
      setRecent(sessionResult.value);
      if (!foldersTouched) setFolders(latestFolders(sessionResult.value));
    } else setError(String(sessionResult.reason));
    setLoading(false);
  }
  onMount(() => {
    // Commit on release so Option used in another shortcut or typed character
    // never changes the parent. Releasing the opening shortcut is ignored.
    let optionAlone = false;
    const down = (event: KeyboardEvent) => {
      // Close the launcher in one press, including from folder suggestions and controls.
      // The integrations dialog closes itself first.
      if (event.key === 'Escape' && !event.isComposing && !integrations()) {
        event.preventDefault(); event.stopPropagation();
        if (!busy()) props.close();
        return;
      }
      if (event.key === 'Alt' && !event.repeat) optionAlone = !event.metaKey && !event.ctrlKey && !event.shiftKey;
      else if (event.key !== 'Alt') optionAlone = false;
    };
    const cancelOption = () => {optionAlone = false;};
    const up = (event: KeyboardEvent) => {
      if (event.key !== 'Alt') return;
      if (optionAlone && !event.metaKey && !event.ctrlKey && !event.shiftKey && !busy()) props.chooseCurrentParent();
      optionAlone = false;
    };
    window.addEventListener('keydown', down, true); window.addEventListener('keyup', up, true);
    window.addEventListener('blur', cancelOption); window.addEventListener('pointerdown', cancelOption, true);
    onCleanup(() => {
      window.removeEventListener('keydown', down, true); window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', cancelOption); window.removeEventListener('pointerdown', cancelOption, true);
    });
    dialog.showModal(); input.focus(); void load();
  });
  onCleanup(() => {disposed = true; generation++; dialog.close();});
  function addFolder(folder: string) {
    foldersTouched = true;
    if (!folders().includes(folder)) setFolders([...folders(), folder]);
    const token = mention();
    if (token) {setQuery(query().slice(0, token.start) + query().slice(token.end)); setCaret(token.start);}
    setBrowse(false); setActive(''); input.focus(); input.setSelectionRange(caret(), caret());
  }
  async function launch(row?: LauncherResult) {
    if (!row || busy()) return;
    setError('');
    // New agent ignores the typed command; attached files still start the session.
    const prompt = row.id === 'new-agent' ? '' : query().trim(), message = !!prompt || attachments.items.length > 0;
    if (row.kind === 'agent' && message && !selectedModel()) {setError('Connect an agent provider, then refresh models.'); return;}
    if (row.kind === 'agent' && (attachments.uploading() || attachments.failed())) {setError(attachments.failed() ? 'Remove failed attachments before starting.' : 'Wait for attachments to finish uploading.'); return;}
    setBusy(true);
    try {
      if (row.kind === 'whiteboard') await props.whiteboard();
      else if (row.kind === 'apps') props.manageApps();
      else if (row.kind === 'agent' && !message) await props.agent(sessionId);
      else if (row.kind === 'agent') {
        const choice = selectedModel()!;
        const values = {approvalsReviewer: ['codex', 'anthropic'].includes(choice.provider) ? approvalMode() : 'user', provider: choice.provider, model: choice.id, effort: effort(), folders: folders(), connectionIds: connectionIds(), prompt, attachments: attachments.payload()};
        const signature = JSON.stringify(values);
        if (previousAttempt && previousAttempt !== signature) {requestId = crypto.randomUUID(); createdSession = undefined;}
        previousAttempt = signature;
        createdSession ||= await api<Session>('/sessions', {id: requestId, sessionId, ...values});
        attachments.sent(values.attachments.map(file => file.id));
        await props.agent(createdSession.id);
      } else if (row.kind === 'search') {
        const search = (await props.search(query().trim())).find(item => item.kind === 'search');
        if (disposed) return;
        if (!search) throw new Error('No search provider is available.');
        await props.navigate(search.url);
      } else if (row.url) await props.navigate(row.url, row.kind === 'integration' || row.kind === 'app' ? row.title : undefined);
      props.close();
    } catch (cause) {setError(String(cause));} finally {setBusy(false);}
  }
  function choose() {
    if (busy()) return;
    if (mention()) {
      if (selected() === 'browse') setBrowse(true);
      else if (selected()?.startsWith('folder:')) addFolder(selected()!.slice(7));
    } else {
      void launch(rows().find(row => row.id === selected()));
    }
  }
  function key(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); const list = ids(), index = list.indexOf(selected()!);
      setActive(list[(index + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length] || '');
      dialog.querySelector('#launcher-results [role="option"][aria-selected="true"]')?.scrollIntoView({block: 'nearest'});
    } else if (event.key === 'Enter' && !event.shiftKey) {event.preventDefault(); choose();}
  }
  const floating = () => !!props.placement && props.placement.value !== 'tab';
  return <dialog ref={dialog} class="new-tab-popup agent-app" classList={{floating: floating()}} aria-label={floating() ? 'New floating window' : 'New tab'} onCancel={event => {event.preventDefault(); if (!busy()) props.close();}}
    onClick={event => {if (event.target === dialog && !busy()) {const r = dialog.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) props.close();}}}>
    <IconButton class="launcher-close" icon="close" variant="ghost" label="Close new tab" disabled={busy()} onClick={props.close}/>
    <Show when={props.placement}>{placement => <PlacementMenu placement={placement()} parents={props.parents} parent={props.parent} setParent={props.setParent} currentParent={props.currentParent} disabled={busy()}/>}</Show>
    <div class="launcher-composer composer" classList={{'is-dragging': drop.dragging()}} onPaste={drop.onPaste} onDragOver={drop.onDragOver} onDragLeave={drop.onDragLeave} onDrop={drop.onDrop}>
      <ComposerAttachmentList attachments={attachments}/>
      <textarea ref={input} role="combobox" aria-label="Search or ask an agent" aria-autocomplete="list" aria-expanded="true" aria-controls="launcher-results" aria-activedescendant={selected() ? `launcher-option-${ids().indexOf(selected()!)}` : undefined}
        placeholder="Search, enter a URL, or ask an agent…" rows={2} value={query()} disabled={busy()} spellcheck={false}
        onInput={event => {setQuery(event.currentTarget.value); setCaret(event.currentTarget.selectionStart);}}
        onClick={() => setCaret(input.selectionStart)} onKeyUp={() => setCaret(input.selectionStart)} onKeyDown={key}/>
      <ComposerBar integrations={offerIntegrations() ? {count: connectionIds().length, open: () => setIntegrations(true)} : undefined}
        model={<ModelEffortSelect label="Model" value={model()} disabled={(loading() && !providers().length) || busy()} placeholder={loading() ? 'Loading models…' : 'No models connected'} options={providers().flatMap(p => p.models.map(m => ({value: JSON.stringify([p.id, m.id]), label: m.name, group: p.name})))} onModel={value => {modelTouched = true; setModel(value);}}
          model={selectedModel()} effort={effort()} onEffort={value => {effortTouched = true; setWantedEffort(value); rememberEffort(value);}} action={{label: 'Refresh models', icon: 'reload', onSelect: () => void load(true)}}/>}
        approval={['codex', 'anthropic'].includes(selectedModel()?.provider || '') ? {value: approvalMode(), disabled: busy(), onChange: value => {setApprovalMode(value); writeApprovalPreference(value);}} : undefined}
        context={<FolderControls folders={folders()} recent={recent().flatMap(session => session.folders)} attachments={attachments} disabled={busy()} onChange={value => {foldersTouched = true; setFolders(value);}}/>}/>
      <div class="accounts-control"><AccountsDialog open={integrations()} onClose={() => setIntegrations(false)} selected={connectionIds()} change={setConnectionIds}/></div>
    </div>
    <div class="launcher-results" id="launcher-results" role="listbox" aria-label={mention() ? 'Recent folders' : 'Suggestions'} aria-busy={searching()}>
      <Show when={mention()} fallback={<For each={rows()}>{(row, index) => <div role="option" id={`launcher-option-${index()}`} aria-selected={selected() === row.id} class="launcher-result" onMouseMove={() => setActive(row.id)} onMouseDown={e => e.preventDefault()} onClick={() => void launch(row)}>
        <span class="launcher-icon" aria-hidden="true"><Show when={row.kind !== 'search' && row.url} fallback={<Icon name={actionIcons[row.kind as keyof typeof actionIcons] || 'globe'} size={18}/>}>
          {url => <TabIcon url={url()} favicon={storedFaviconUrl(url())} size={18}/>}
        </Show></span><div><strong>{row.title}</strong><small>{row.detail}</small></div><span class="launcher-enter">↵</span>
      </div>}</For>}>
        <For each={matchingFolders()}>{(folder, index) => <div role="option" id={`launcher-option-${index()}`} aria-selected={selected() === `folder:${folder}`} class="launcher-result" onMouseMove={() => setActive(`folder:${folder}`)} onMouseDown={e => e.preventDefault()} onClick={() => addFolder(folder)}><Icon name="folder" size={18}/><div><strong>{basename(folder)}</strong><small>{folder}</small></div></div>}</For>
        <div role="option" id={`launcher-option-${matchingFolders().length}`} aria-selected={selected() === 'browse'} class="launcher-result" onMouseMove={() => setActive('browse')} onMouseDown={e => e.preventDefault()} onClick={() => setBrowse(true)}><Icon name="folder-plus" size={18}/><div><strong>Browse folders…</strong><small>{matchingFolders().length ? 'Choose another working folder' : 'No matching recent folders'}</small></div></div>
      </Show>
    </div>
    <Show when={error() || searchError()}><p class="launcher-error" role="alert">{error() || searchError()}</p></Show>
    <Show when={!loading() && !providers().length}><section class="launcher-providers" aria-label="Connect an agent"><p>To use agents, connect Codex, Claude or Ollama, then choose <strong>Refresh models</strong> in the model menu.</p><ProviderHelp revision={providers()}/></section></Show>
    <div class="launcher-footer"><div class="launcher-hints"><span>↑ ↓ to select · Enter to open</span><span>{busy() ? 'Opening…' : searching() && !mention() ? 'Searching…' : 'Esc to close'}</span></div></div>
    <Show when={browse()}><FolderPicker choose={addFolder} close={() => {setBrowse(false); input.focus();}}/></Show>
  </dialog>;
}

const placementLabel = (value: LaunchPlacement, target?: string, parent?: string) =>
  value === 'tab' ? (parent ? `New subtab of ${parent}` : 'Open as a new tab') : value === 'pinned' ? `Floating, pinned to ${target || 'this tab'}` : 'Floating over every tab';

/**
 * Beside the launcher's close button: where the result opens. The icon shows
 * the choice: a new tab, a subtab of the current group's parent, a floating
 * window pinned to the current tab, or one floating over every tab.
 */
function PlacementMenu(props: {placement: NonNullable<Parameters<typeof NewTabPopup>[0]['placement']>; parents: ParentTabChoice[]; parent: string | null;
  setParent: (id: string | null) => void; currentParent?: ParentTabChoice; disabled?: boolean}) {
  let trigger!: HTMLButtonElement, menu!: HTMLDivElement;
  const tab = () => props.placement.value === 'tab';
  const parent = () => tab() ? props.parents.find(row => row.id === props.parent) : undefined;
  const icon = () => props.placement.value === 'pinned' ? 'pin' : props.placement.value === 'floating' ? 'float' : parent() ? 'subtab' : 'new-tab';
  const label = () => placementLabel(props.placement.value, props.placement.target, parent()?.title || undefined);
  function toggle() {
    if (menu.matches(':popover-open')) {menu.hidePopover(); return;}
    menu.showPopover();
    const box = trigger.getBoundingClientRect();
    Object.assign(menu.style, {top: `${box.bottom + 4}px`, left: `${Math.max(8, box.right - menu.offsetWidth)}px`});
  }
  const choose = (value: LaunchPlacement, parentId: string | null = null) => {
    menu.hidePopover();
    if (value === 'tab') props.setParent(parentId);
    props.placement.set(value);
  };
  const check = (on: boolean) => <Show when={on}><Icon name="check" size={15} class="floating-state-check"/></Show>;
  return <>
    <button ref={trigger} type="button" class="floating-control launcher-placement" aria-haspopup="menu" aria-label={label()} title={label()}
      disabled={props.disabled} onClick={toggle}><Icon name={icon()} size={16}/></button>
    <div ref={menu} class="floating-state-menu launcher-placement-menu" popover="auto" role="menu" aria-label="Open in">
      <button type="button" role="menuitemradio" aria-checked={tab() && !parent()} onClick={() => choose('tab')}>
        <Icon name="new-tab" size={15}/><span>New tab<small>Opens in a tab</small></span>{check(tab() && !parent())}
      </button>
      <Show when={parent() || props.currentParent}>{group => <button type="button" role="menuitemradio" aria-checked={!!parent()} onClick={() => choose('tab', group().id)}>
        <Icon name="subtab" size={15}/><span>New subtab<small>Under {group().title || 'New tab'}</small></span>{check(!!parent())}
      </button>}</Show>
      <hr/>
      <button type="button" role="menuitemradio" aria-checked={props.placement.value === 'pinned'} disabled={!props.placement.target} onClick={() => choose('pinned')}>
        <Icon name="pin" size={15}/><span>Pin to this tab<small>{props.placement.target ? `Floating on ${props.placement.target}` : 'No tab open'}</small></span>{check(props.placement.value === 'pinned')}
      </button>
      <button type="button" role="menuitemradio" aria-checked={props.placement.value === 'floating'} onClick={() => choose('floating')}>
        <Icon name="float" size={15}/><span>Float over every tab<small>Stays as you switch tabs</small></span>{check(props.placement.value === 'floating')}
      </button>
    </div>
  </>;
}
