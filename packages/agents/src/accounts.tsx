import {For, Show, createEffect, createSignal, on, onCleanup} from 'solid-js';
import {api} from './client';
import {Dialog} from '../../browser/ui/design-system/components';
import {Icon} from '../../browser/ui/design-system/icons';
import {ConversationLink} from './conversation-link';

type Account = {id: string; email: string; state: string};
type Snapshot = {configured: boolean; connecting: boolean; authorizationUrl?: string; error: string; accounts: Account[]};
export function Accounts(props: {selected: string[]; change: (ids: string[]) => void | Promise<void>}) {
  const [open, setOpen] = createSignal(false);
  return <div class="accounts-control">
    <button class="integrations-trigger" type="button" aria-haspopup="dialog" aria-expanded={open()} onClick={() => setOpen(true)}><Icon name="grid" size={15}/>Integrations<Show when={props.selected.length}><span class="integration-count">{props.selected.length}</span></Show></button>
    <AccountsDialog open={open()} onClose={() => setOpen(false)} selected={props.selected} change={props.change}/>
  </div>;
}
// The integrations dialog on its own, for controls that open it from a menu.
export function AccountsDialog(props: {open: boolean; onClose: () => void; selected: string[]; change: (ids: string[]) => void | Promise<void>}) {
  const open = () => props.open;
  const [state, setState] = createSignal<Snapshot>();
  const [error, setError] = createSignal(''), [busy, setBusy] = createSignal(false), [clientPath, setClientPath] = createSignal('');
  const [authUrl, setAuthUrl] = createSignal('');
  let timer: ReturnType<typeof setTimeout> | undefined, disposed = false;
  async function refresh() {
    clearTimeout(timer);
    try {
      const next = await api<Snapshot>('/accounts'); if (disposed) return;
      setState(next); if (next.authorizationUrl) setAuthUrl(next.authorizationUrl); else if (!next.connecting) setAuthUrl('');
      if (open() && next.connecting) timer = setTimeout(refresh, 1000);
    } catch (error) {if (!disposed) setError(String(error));}
  }
  async function action(run: () => Promise<unknown>) {
    if (busy()) return;
    setBusy(true); setError('');
    try {await run(); await refresh();} catch (error) {setError(String(error));} finally {setBusy(false);}
  }
  function close() {props.onClose(); clearTimeout(timer);}
  createEffect(on(open, value => {if (value) void refresh(); else clearTimeout(timer);}));
  onCleanup(() => {disposed = true; clearTimeout(timer);});
  return <>
    <Dialog open={open()} onClose={close} title="Integrations" description="Choose which accounts this conversation can use.">
    <Show when={open()}><section class="accounts-panel" aria-label="Google Workspace accounts">
      <div class="integration-provider"><span class="integration-provider-icon"><Icon name="globe" size={22}/></span><div><h3>Google Workspace</h3><p>Gmail <span class="integration-access">Read-only</span></p></div></div>
      <p class="integration-description">Search and read your inbox without confirmation. Sending and changing mail are unavailable.</p>
      <Show when={state()} fallback={<p role="status">Loading accounts…</p>}>
        <For each={state()?.accounts}>{account => <div class="account-row">
          <label><input type="checkbox" aria-label={`Use ${account.email}`} checked={props.selected.includes(account.id)} disabled={busy() || account.state !== 'connected'}
            onChange={event => {const checked = event.currentTarget.checked; void action(async () => props.change(checked ? [...props.selected, account.id] : props.selected.filter(id => id !== account.id)));}}/>
            <span>{account.email}<small>{account.state === 'connected' ? 'Gmail · Read-only' : 'Access disabled · cleanup needed'}</small></span></label>
          <button type="button" disabled={busy()} onClick={() => void action(async () => {
            const result = await api<{warning?: string}>(`/accounts/${account.id}/disconnect`, {});
            await props.change(props.selected.filter(id => id !== account.id)); if (result.warning) setError(result.warning);
          })}>Disconnect</button>
        </div>}</For>
        <Show when={!state()?.accounts.length}><p class="muted">Connect your Google account to get started.</p></Show>
        <Show when={!state()?.configured}>
          <div class="account-setup"><strong>Set up Google sign-in</strong><p>This pilot uses your own Google Desktop app OAuth client. Enable the Gmail API and add your Google account as a test user in Google Cloud.</p>
            <label>OAuth client JSON file<input aria-label="Google OAuth client file" placeholder="/Users/you/Downloads/client_secret.json" value={clientPath()} onInput={e => setClientPath(e.currentTarget.value)}/></label>
            <button type="button" disabled={busy() || !clientPath().trim()} onClick={() => void action(async () => {await api('/accounts/configure', {path: clientPath().trim()}); setClientPath('');})}>Use client file</button>
          </div>
        </Show>
        <Show when={state()?.connecting} fallback={<button type="button" disabled={busy() || !state()?.configured} onClick={() => void action(async () => {const result = await api<{url: string}>('/accounts/connect', {}); setAuthUrl(result.url);})}>Connect Google account</button>}>
          <p role="status">Waiting for Google sign-in…</p>
          <Show when={authUrl()}><ConversationLink href={authUrl()}>Continue to Google sign-in ↗</ConversationLink></Show>
          <button type="button" disabled={busy()} onClick={() => void action(async () => {await api('/accounts/cancel', {});})}>Cancel sign-in</button>
        </Show>
        <Show when={state()?.configured && !state()?.connecting}><details><summary>Change OAuth client</summary>
          <label>OAuth client JSON file<input aria-label="Replacement Google OAuth client file" value={clientPath()} onInput={e => setClientPath(e.currentTarget.value)}/></label>
          <button type="button" disabled={busy() || !clientPath().trim()} onClick={() => void action(async () => {await api('/accounts/configure', {path: clientPath().trim()}); setClientPath('');})}>Use client file</button>
        </details></Show>
      </Show>
      <p class="integration-privacy">Retrieved mail is shared with your selected model and saved in this conversation.</p>
      <Show when={error() || state()?.error}><p class="error" role="alert">{error() || state()?.error}</p></Show>
    </section></Show></Dialog>
  </>;
}
