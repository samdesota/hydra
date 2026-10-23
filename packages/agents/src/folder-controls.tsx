import {For, Show, createSignal} from 'solid-js';
import {FolderPicker} from './folder-picker';
import {Icon} from '../../browser/ui/design-system/icons';
import {MenuSelect} from '../../browser/ui/design-system/menu-select';

const basename = (folder: string) => folder.split('/').filter(Boolean).at(-1) || folder;
export function FolderControls(props: {
  folders: string[];
  recent: string[];
  disabled?: boolean;
  onChange: (folders: string[]) => void;
}) {
  const [browsing, setBrowsing] = createSignal<{replace?: string}>();
  let controls!: HTMLDivElement;
  const options = (current?: string) => [...new Set([...(current ? [current] : []), ...props.recent])]
    .filter(folder => folder === current || !props.folders.includes(folder))
    .map(folder => ({value: folder, label: basename(folder), description: folder, icon: 'folder' as const}));
  function focusAdd() {controls.querySelector<HTMLButtonElement>('[aria-label="Add folder"]')?.focus();}
  function choose(folder: string, replace?: string) {
    if (props.disabled) return;
    const next = replace ? props.folders.map(value => value === replace ? folder : value) : [...props.folders, folder];
    setBrowsing(undefined);
    props.onChange([...new Set(next)]);
    focusAdd();
  }
  function remove(folder: string) {
    props.onChange(props.folders.filter(value => value !== folder));
    focusAdd();
  }
  return <div ref={controls} class="folder-controls" role="group" aria-label="Working folders">
    <For each={props.folders}>{folder => <span class="folder-control-chip" title={folder}>
      <MenuSelect label={`Change folder ${basename(folder)}`} caption={basename(folder)} icon="folder" hideCaret value={folder} disabled={props.disabled}
        options={options(folder)} onChange={value => choose(value, folder)} action={{label: 'Browse folders…', icon: 'folder', onSelect: () => setBrowsing({replace: folder})}}/>
      <button type="button" class="folder-control-remove" aria-label={`Remove folder ${basename(folder)}`} title={`Remove ${folder}`} disabled={props.disabled} onClick={() => remove(folder)}><Icon name="close" size={12}/></button>
    </span>}</For>
    <MenuSelect label="Add folder" icon="plus" iconOnly disabled={props.disabled} options={options()} onChange={folder => choose(folder)}
      action={{label: 'Browse folders…', icon: 'folder', onSelect: () => setBrowsing({})}}/>
    <Show when={browsing()}><FolderPicker choose={folder => choose(folder, browsing()?.replace)} close={() => {setBrowsing(undefined); focusAdd();}}/></Show>
  </div>;
}
