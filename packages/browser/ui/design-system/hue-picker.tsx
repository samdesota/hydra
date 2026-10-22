import {For, createUniqueId} from 'solid-js';
import {Button} from './components';
import {DEFAULT_HUE} from './theme';

const presets = [
  {name: 'Blue', hue: DEFAULT_HUE}, {name: 'Sage', hue: 145},
  {name: 'Lilac', hue: 300}, {name: 'Rose', hue: 15}, {name: 'Amber', hue: 75},
];

export function HuePicker(props: {value: number; onChange: (hue: number) => void; workspace?: boolean}) {
  const id = createUniqueId();
  return <div class="ds-hue-picker">
    <Button class="ds-hue-trigger" popovertarget={id} aria-label={props.workspace ? "Customize workspace hue" : "Customize theme hue"}>
      <span class="ds-hue-dot"/>Hue
    </Button>
    <div id={id} class="ds-hue-popover" popover="auto" aria-labelledby={`${id}-title`}>
      <div class="ds-hue-heading"><label id={`${id}-title`} for={`${id}-range`}>{props.workspace ? "Workspace hue" : "Theme hue"}</label><output for={`${id}-range`}>{props.value}°</output></div>
      <p>Tint your surfaces and accents.</p>
      <input id={`${id}-range`} class="ds-hue-range" type="range" min="0" max="359" step="1"
        value={props.value} aria-valuetext={`${props.value} degrees`} onInput={event => props.onChange(event.currentTarget.valueAsNumber)}/>
      <div class="ds-hue-presets" role="group" aria-label="Hue presets">
        <For each={presets}>{preset => <button type="button" title={preset.name} aria-label={`${preset.name} hue`} aria-pressed={props.value === preset.hue}
          style={{'--ds-preset-hue': String(preset.hue)}} onClick={() => props.onChange(preset.hue)}><span/></button>}</For>
        <Button variant="ghost" size="sm" onClick={() => props.onChange(DEFAULT_HUE)}>Reset</Button>
      </div>
    </div>
  </div>;
}
