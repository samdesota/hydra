import {Button} from '../../browser/ui/design-system';
import {MenuSelect} from '../../browser/ui/design-system/menu-select';
import type {ModelSettingsValue} from './model-settings';
export function SpellingSettings(props: {settings: ModelSettingsValue; busy: boolean; select(value: {provider: string; model: string}): void; models(): void}) {
  return <section aria-label="Formatting settings">
    <h3>Spelling suggestions</h3>
    <p class="settings-description">Suggest up to three corrections for misspelled words.</p>
    <div class="formatting-model-row"><div><strong>Suggestion model</strong><p class="settings-note">A fast model keeps right-click suggestions responsive.</p></div>
      <MenuSelect label="Spelling suggestion model" disabled={props.busy} value={JSON.stringify([props.settings.spelling.provider, props.settings.spelling.model])}
        options={props.settings.connections.filter(connection => connection.connected).flatMap(connection => connection.models.map(model => ({value: JSON.stringify([connection.provider, model.id]), label: model.name, description: model.id === model.name ? undefined : model.id, group: connection.name})))}
        onChange={value => {const [provider, model] = JSON.parse(value); props.select({provider, model});}}
        searchPlaceholder="Search models…"/>
    </div>
    <Button variant="ghost" size="sm" onClick={props.models}>Manage model connections</Button>
  </section>;
}
