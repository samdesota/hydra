import {Show, createSignal, onCleanup, onMount} from 'solid-js';
// @ts-ignore Chromium-provided bridge
import {sendWithPromise} from 'chrome://resources/js/cr.js';
import {Button, Checkbox} from './design-system';

// Mirrors hydra/updater.cc.
type UpdaterState = {supported: boolean; active: boolean; canCheck: boolean; automatic: boolean; version: string; lastCheck?: number};

// Settings › Updates. Sparkle shows its own native windows for a check, the
// release notes and the install, so this only starts one and keeps the preference.
export function UpdatesSettings() {
  const [state, setState] = createSignal<UpdaterState>(), [error, setError] = createSignal('');
  async function send(message: string, ...args: unknown[]) {
    try {setState(await sendWithPromise(message, ...args) as UpdaterState); setError('');}
    catch (cause) {setError(cause instanceof Error ? cause.message : 'Could not read the update status.');}
  }
  onMount(() => {
    void send('hydraUpdaterState');
    // The native check reports to its own window, so watch for it to finish.
    const timer = setInterval(() => void send('hydraUpdaterState'), 2000);
    onCleanup(() => clearInterval(timer));
  });
  return <section class="settings-appearance" aria-labelledby="settings-updates-heading">
    <h3 id="settings-updates-heading">Updates</h3>
    <Show when={state()}>{value => <Show when={value().active} fallback={<p class="settings-description">{value().supported
      ? 'Updates are off because Hydra was opened with a custom profile folder.'
      : 'This is a development build, so it does not update itself.'}</p>}>
      <p class="settings-description">You have Hydra {value().version}. {value().lastCheck ? `Last checked ${new Date(value().lastCheck!).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'})}.` : 'Not checked for updates yet.'}</p>
      <Checkbox checked={value().automatic} onChange={enabled => void send('hydraSetAutomaticUpdateChecks', enabled)}>Check for updates automatically</Checkbox>
      <p class="settings-note">Hydra restarts to finish an update, which stops running agent turns.</p>
      <div class="settings-actions"><Button disabled={!value().canCheck} onClick={() => void send('hydraCheckForUpdates')}>{value().canCheck ? 'Check for Updates…' : 'Checking…'}</Button></div>
    </Show>}</Show>
    <Show when={error()}><p class="settings-feedback settings-error" role="alert">{error()}</p></Show>
  </section>;
}
