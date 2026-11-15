import {AddressBar} from './address-bar';
import type {AddressSearch} from './address-results';
import {createEffect, createSignal, onCleanup, type JSX} from 'solid-js';
import {IconButton} from './design-system';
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
  function navigate(action: 'back' | 'forward' | 'reload') {
    const tab = props.tab;
    if (tab) props.run(() => props.api[action](tab.nativeId));
  }
  return <nav onPointerDown={props.focus} class="navigation-bar" classList={{'agent-controlled': !!props.control}} aria-label="Browser navigation" style={pageToolbarStyle(props.tab?.backgroundColor)}>
    <IconButton class="navigation-back" variant="ghost" size="sm" icon="arrow" label="Back"
      disabled={!props.tab || !history().canGoBack} onClick={() => navigate('back')}/>
    <IconButton variant="ghost" size="sm" icon="arrow" label="Forward"
      disabled={!props.tab || !history().canGoForward} onClick={() => navigate('forward')}/>
    <IconButton variant="ghost" size="sm" icon="reload" label="Reload"
      disabled={!props.tab} onClick={() => navigate('reload')}/>
    <AddressBar display="url" identity={props.tab?.nativeId} url={props.tab?.url || ''} title={props.tab?.title} label="Address"
      disabled={!props.tab} search={props.search} navigate={url => props.tab ? props.api.navigate(props.tab.nativeId, url) : Promise.resolve()}/>
    {props.control}
  </nav>;
}
