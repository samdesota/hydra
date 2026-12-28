import {For, Show, createSignal, onMount, type JSX} from 'solid-js';
import {api} from '../../agents/src/client';
import {AgentModelSettings, AppsModelSettings, ModelConnections, type ModelSettingsValue} from '../../agents/src/model-settings';
import {SpellingSettings} from '../../agents/src/spelling-settings';
import {ModulesSettings} from './modules-settings';
import {UpdatesSettings} from './updates-settings';
const tabs = ['Appearance', 'Input', 'Models', 'Formatting', 'Modules', 'Updates'] as const;
export function SettingsPanel(props: {children: JSX.Element; input: JSX.Element}) {
  const [tab, setTab] = createSignal<string>('Appearance');
  const [settings, setSettings] = createSignal<ModelSettingsValue>();
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const [status, setStatus] = createSignal('');
  const chooseTab = (value: string) => {setTab(value); setError(''); setStatus('');};
  async function load() {
    setBusy(true); setError('');
    try {setSettings(await api<ModelSettingsValue>('/model-settings'));}
    catch (cause) {setError(cause instanceof Error ? cause.message : 'Could not load settings.');}
    finally {setBusy(false);}
  }
  onMount(() => void load());
  async function update(route: string, body: unknown) {
    setBusy(true); setError(''); setStatus('');
    try {setSettings(await api<ModelSettingsValue>(route, body)); setStatus('Saved'); return true;}
    catch (cause) {setError(cause instanceof Error ? cause.message : 'Could not save settings.'); return false;}
    finally {setBusy(false);}
  }
  return <div class="settings-panel">
    <div role="tablist" aria-label="Settings sections" class="settings-tabs"><For each={tabs}>{name => <button type="button" role="tab" id={`settings-tab-${name}`} aria-controls={`settings-content-${name}`} aria-selected={tab() === name} tabIndex={tab() === name ? 0 : -1}
      onClick={() => chooseTab(name)} onKeyDown={event => {
        const index = tabs.indexOf(name);
        const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
        if (next < 0) return; event.preventDefault(); chooseTab(tabs[next]);
        (event.currentTarget.parentElement!.children[next] as HTMLElement).focus();
      }}>{name}</button>}</For></div>
    <div class="settings-content" role="tabpanel" id={`settings-content-${tab()}`} aria-labelledby={`settings-tab-${tab()}`} tabIndex={0}>
      <Show when={tab() === 'Appearance'}>{props.children}</Show>
      <Show when={tab() === 'Input'}>{props.input}</Show>
      <Show when={tab() === 'Modules'}><ModulesSettings/></Show>
      <Show when={tab() === 'Updates'}><UpdatesSettings/></Show>
      <Show when={tab() !== 'Appearance' && tab() !== 'Input' && tab() !== 'Modules' && tab() !== 'Updates'}>
        <Show when={settings()}>{value => <>
          <Show when={tab() === 'Models'}><ModelConnections connections={value().connections} busy={busy()} update={body => update('/model-settings/connection', body)}/>
            <AgentModelSettings settings={value()} busy={busy()} select={body => void update('/agent-model-settings', body)}/>
            <AppsModelSettings settings={value()} busy={busy()} select={body => void update('/apps-model-settings', body)}/></Show>
          <Show when={tab() === 'Formatting'}><SpellingSettings settings={value()} busy={busy()} select={body => void update('/spelling-settings', body)} models={() => chooseTab('Models')}/></Show>
        </>}</Show>
        <Show when={busy()}><p class="settings-feedback" role="status">Working…</p></Show>
        <Show when={error()}><p class="settings-feedback settings-error" role="alert">{error()} <Show when={!settings()}><button type="button" onClick={() => void load()}>Retry</button></Show></p></Show>
        <Show when={status()}><p class="settings-feedback" role="status">{status()}</p></Show>
      </Show>
    </div>
  </div>;
}
