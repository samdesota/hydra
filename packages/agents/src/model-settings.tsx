import {For, Show, createSignal} from 'solid-js';
import {Button, Field, Input} from '../../browser/ui/design-system';
import {MenuSelect} from '../../browser/ui/design-system/menu-select';
export type ModelConnection = {provider: string; name: string; connected: boolean; models: {id: string; name: string}[]};
export type ModelSettingsValue = {spelling: {provider: string; model: string}; apps: {provider: string; model: string}; connections: ModelConnection[]};
// Options for a model picker: every model of every connected provider.
export function modelOptions(connections: ModelConnection[]) {
  return connections.filter(connection => connection.connected).flatMap(connection => connection.models.map(model => ({value: JSON.stringify([connection.provider, model.id]), label: model.name, description: model.id === model.name ? undefined : model.id, group: connection.name})));
}
// The model AppKit apps get when they request "default".
export function AppsModelSettings(props: {settings: ModelSettingsValue; busy: boolean; select(value: {provider: string; model: string}): void}) {
  return <section aria-label="Apps model" class="apps-model-settings">
    <h3>Apps</h3><p class="settings-description">Apps you build can use these connected models. Keys stay in Hydra.</p>
    <div class="formatting-model-row"><div><strong>Default app model</strong><p class="settings-note">Used unless an app asks for a specific connected model.</p></div>
      <MenuSelect label="Default app model" disabled={props.busy} value={JSON.stringify([props.settings.apps.provider, props.settings.apps.model])}
        options={modelOptions(props.settings.connections)}
        onChange={value => {const [provider, model] = JSON.parse(value); props.select({provider, model});}}
        searchPlaceholder="Search models…"/>
    </div>
  </section>;
}
export function ModelConnections(props: {connections: ModelConnection[]; busy: boolean; update(body: unknown): Promise<boolean>}) {
  const [editing, setEditing] = createSignal('');
  const [key, setKey] = createSignal('');
  return <section aria-label="Model connections">
    <h3>Models</h3><p class="settings-description">Connect providers once, then choose their models across Hydra.</p>
    <div class="model-connections"><For each={props.connections}>{connection => <div class="model-connection">
      <div class="model-connection-row"><div><strong>{connection.name}</strong><span>{connection.provider === 'anthropic' ? 'Uses your Claude sign-in' : connection.connected ? `${connection.models.length} ${connection.models.length === 1 ? 'model' : 'models'} available` : 'Not connected'}</span></div>
        <Show when={connection.provider !== 'anthropic'} fallback={<span class="settings-badge">Existing sign-in</span>}>
          <Button size="sm" variant={connection.connected ? 'ghost' : 'secondary'} disabled={props.busy} onClick={() => {setEditing(editing() === connection.provider ? '' : connection.provider); setKey('');}}>{connection.connected ? 'Manage' : 'Connect'}</Button>
        </Show>
      </div>
      <Show when={editing() === connection.provider}><form class="model-connection-form" onSubmit={async event => {
        event.preventDefault();
        if (await props.update({provider: connection.provider, action: 'connect', apiKey: key().trim()})) {setKey(''); setEditing('');}
      }}>
        <Field label={connection.connected ? 'New API key' : 'API key'}>{attrs => <Input {...attrs} type="password" autocomplete="off" value={key()} disabled={props.busy} onInput={event => setKey(event.currentTarget.value)} placeholder={connection.provider === 'gemini' ? 'Google AI Studio API key' : 'OpenRouter API key'}/>}</Field>
        <div class="model-connection-actions"><Button type="submit" size="sm" variant="primary" disabled={props.busy || !key().trim()}>{connection.connected ? 'Update key' : 'Connect'}</Button>
          <Show when={connection.connected}><Button size="sm" disabled={props.busy} onClick={() => void props.update({provider: connection.provider, action: 'refresh'})}>Refresh models</Button>
          <Button size="sm" variant="ghost" disabled={props.busy} onClick={async () => {if (await props.update({provider: connection.provider, action: 'disconnect'})) {setEditing(''); setKey('');}}}>Disconnect</Button></Show>
          <Button size="sm" variant="ghost" disabled={props.busy} onClick={() => {setEditing(''); setKey('');}}>Cancel</Button>
        </div>
        <p class="settings-note">API usage is billed by the provider. Keys stay in this browser profile.</p>
        <Show when={connection.connected}><p class="settings-note">Disconnecting switches spelling back to Claude Haiku and apps back to Claude Sonnet if they use this provider.</p></Show>
      </form></Show>
    </div>}</For></div>
  </section>;
}
