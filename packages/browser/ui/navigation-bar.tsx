import {AddressBar} from './address-bar';
import type {AddressSearch} from './address-results';
import {Show, createEffect, createSignal, onCleanup, type JSX} from 'solid-js';
import {AGENT_PAGE_TITLE, agentIdFromUrl, agentPageTitle} from '../../agents/src/tabs';
import {BrowserControls} from './browser-controls';
import type {NativeTab} from './controller';
import {type NavigationApi} from './navigation';
import {pageToolbarStyle} from './page-toolbar-style';

export function NavigationBar(props: {
  focus?: () => void;
  tab?: NativeTab; search: AddressSearch; api: NavigationApi; report: (error: unknown) => void;
  run: (action: () => Promise<void>) => void;
  /** Shown when an agent controls this tab. */
  control?: JSX.Element;
}) {
  const [history, setHistory] = createSignal({canGoBack: false, canGoForward: false});
  let previousId: string | undefined;
  let request = 0;
  createEffect(() => {
    const tab = props.tab;
    if (tab?.nativeId !== previousId) {
      previousId = tab?.nativeId;
      setHistory({canGoBack: false, canGoForward: false});
    }
    const version = ++request;
    if (tab) void props.api.history(tab.nativeId).then(state => {
      if (version === request) setHistory(state);
    }).catch(error => { if (version === request) props.report(error); });
  });
  onCleanup(() => { ++request; });
  // Conversation pages share the shell's theme, so their bar keeps the shell's colors.
  const agentPage = () => !!agentIdFromUrl(props.tab?.url || '');
  const agentTitle = () => agentPageTitle(props.tab?.title || '', props.tab?.url || '') || AGENT_PAGE_TITLE;
  function navigate(action: 'back' | 'forward' | 'reload') {
    const tab = props.tab;
    if (tab) props.run(() => props.api[action](tab.nativeId));
  }
  return <nav onPointerDown={props.focus} class="navigation-bar" classList={{'agent-controlled': !!props.control}} aria-label="Browser navigation" style={agentPage() ? undefined : pageToolbarStyle(props.tab?.backgroundColor)}>
    <BrowserControls history={history()} disabled={!props.tab} navigate={navigate}/>
    {/* Agent conversations are Hydra pages: their address is an identity, not a destination. */}
    <Show when={!agentPage()} fallback={<span class="navigation-title" title={agentTitle()}>{agentTitle()}</span>}>
      <AddressBar display="url" identity={props.tab?.nativeId} url={props.tab?.url || ''} title={props.tab?.title} label="Address"
        disabled={!props.tab} search={props.search} navigate={url => props.tab ? props.api.navigate(props.tab.nativeId, url) : Promise.resolve()}/>
    </Show>
    {props.control}
  </nav>;
}
