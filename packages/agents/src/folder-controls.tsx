import {For, Show, createSignal} from 'solid-js';
import {FolderPicker} from './folder-picker';
import type {ComposerAttachments} from './attachments';
import {Icon} from '../../browser/ui/design-system/icons';
import {MenuSelect, type SelectOption} from '../../browser/ui/design-system/menu-select';

const basename = (folder: string) => folder.split('/').filter(Boolean).at(-1) || folder;
const UPLOAD = '\0upload';

// The composer's + menu: upload files, and before a session starts, add a
// working folder from recent ones or the folder browser.
export function AddMenu(props: {
  attachments: ComposerAttachments;
  disabled?: boolean;
  folders?: {options: SelectOption[]; choose: (folder: string) => void; browse: () => void};
}) {
  let input!: HTMLInputElement;
  const options = (): SelectOption[] => [
    {value: UPLOAD, label: 'Upload files…', icon: 'paperclip', group: props.folders ? 'Files' : undefined},
    ...(props.folders?.options || []).map(option => ({...option, group: 'Recent folders'})),
  ];
  return <>
    <input ref={input} type="file" multiple hidden aria-hidden="true" tabIndex={-1} onChange={event => {props.attachments.add([...event.currentTarget.files || []]); event.currentTarget.value = '';}}/>
    <span class="composer-add">
      <MenuSelect label={props.folders ? 'Add files or folders' : 'Add files'} icon="plus" iconOnly disabled={props.disabled} options={options()} searchable={!!props.folders?.options.length}
        searchPlaceholder="Search folders…" onChange={value => value === UPLOAD ? input.click() : props.folders?.choose(value)}
        action={props.folders ? {label: 'Browse folders…', icon: 'folder', onSelect: props.folders.browse} : undefined}/>
    </span>
  </>;
}

// The chosen folders followed by the + menu, for composers that set up a session.
export function FolderControls(props: {
  folders: string[];
  recent: string[];
  attachments: ComposerAttachments;
  disabled?: boolean;
  onChange: (folders: string[]) => void;
}) {
  const [browsing, setBrowsing] = createSignal<{replace?: string}>();
  let controls!: HTMLDivElement;
  const options = (current?: string) => [...new Set([...(current ? [current] : []), ...props.recent])]
    .filter(folder => folder === current || !props.folders.includes(folder))
    .map(folder => ({value: folder, label: basename(folder), description: folder, icon: 'folder' as const}));
  function focusAdd() {controls.querySelector<HTMLButtonElement>('.composer-add [data-select-trigger]')?.focus();}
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
  return <div ref={controls} class="folder-controls" role="group" aria-label="Files and working folders">
    <For each={props.folders}>{folder => <span class="folder-control-chip" title={folder}>
      <MenuSelect label={`Change folder ${basename(folder)}`} caption={basename(folder)} icon="folder" hideCaret value={folder} disabled={props.disabled}
        options={options(folder)} onChange={value => choose(value, folder)} action={{label: 'Browse folders…', icon: 'folder', onSelect: () => setBrowsing({replace: folder})}}/>
      <button type="button" class="folder-control-remove" aria-label={`Remove folder ${basename(folder)}`} title={`Remove ${folder}`} disabled={props.disabled} onClick={() => remove(folder)}><Icon name="close" size={12}/></button>
    </span>}</For>
    <AddMenu attachments={props.attachments} disabled={props.disabled}
      folders={{options: options(), choose: folder => choose(folder), browse: () => setBrowsing({})}}/>
    <Show when={browsing()}><FolderPicker choose={folder => choose(folder, browsing()?.replace)} close={() => {setBrowsing(undefined); focusAdd();}}/></Show>
  </div>;
}
