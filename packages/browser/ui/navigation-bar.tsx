import {createEffect, createSignal, onCleanup, untrack} from 'solid-js';
import {IconButton, Input} from './design-system';
import type {NativeTab} from './controller';
import {navigationUrl, type NavigationApi} from './navigation';
import {pageToolbarStyle} from './page-toolbar-style';

export function NavigationBar(props: {
  tab?: NativeTab; api: NavigationApi; report: (error: unknown) => void;
  run: (action: () => Promise<void>) => void;
}) {
  const [draft, setDraft] = createSignal('');
  const [editing, setEditing] = createSignal(false);
  const [history, setHistory] = createSignal({canGoBack: false, canGoForward: false});
  let previousId: string | undefined;
  let request = 0;
  createEffect(() => {
    const tab = props.tab;
    if (tab?.nativeId !== previousId) {
      previousId = tab?.nativeId;
      setEditing(false);
      setHistory({canGoBack: false, canGoForward: false});
    }
    if (!untrack(editing)) setDraft(tab?.url || '');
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
  return <nav class="navigation-bar" aria-label="Browser navigation" style={pageToolbarStyle(props.tab?.backgroundColor)}>
    <IconButton class="navigation-back" variant="ghost" size="sm" icon="arrow" label="Back"
      disabled={!props.tab || !history().canGoBack} onClick={() => navigate('back')}/>
    <IconButton variant="ghost" size="sm" icon="arrow" label="Forward"
      disabled={!props.tab || !history().canGoForward} onClick={() => navigate('forward')}/>
    <IconButton variant="ghost" size="sm" icon="reload" label="Reload"
      disabled={!props.tab} onClick={() => navigate('reload')}/>
    <form class="address-form" onSubmit={event => {
      event.preventDefault();
      const tab = props.tab;
      if (!tab) return;
      props.run(async () => {
        const url = navigationUrl(draft());
        const submitted = draft();
        await props.api.navigate(tab.nativeId, url);
        if (props.tab?.nativeId === tab.nativeId && draft() === submitted) setEditing(false);
      });
    }}>
      <Input aria-label="Address" placeholder="Enter a URL" value={draft()} disabled={!props.tab}
        spellcheck={false} autocomplete="off" autocapitalize="off"
        onFocus={event => event.currentTarget.select()}
        onInput={event => { setEditing(true); setDraft(event.currentTarget.value); }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            setEditing(false); setDraft(props.tab?.url || ''); event.currentTarget.blur();
          }
        }}/>
    </form>
  </nav>;
}
