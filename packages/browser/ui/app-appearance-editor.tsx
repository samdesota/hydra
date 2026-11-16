import {isIconName} from './design-system/icons';
import {createSignal, Show} from 'solid-js';
import type {AppRpc} from '../../app-kit/src/frame';
import type {AppIconInput} from '../../app-kit/src/appearance';
import type {Installed} from './apps-panel';
import {Button, Field, Input, Icon} from './design-system';
import {EmojiPicker} from './emoji-picker';

export function AppAppearanceEditor(props: {app: Installed; rpc: AppRpc; saved: () => Promise<unknown>; close: () => void}) {
  const [name, setName] = createSignal(props.app.manifest.name);
  const initial = props.app.icon;
  const [icon, setIcon] = createSignal<AppIconInput>(initial?.type === 'image' ? {type: 'image', data: initial.src.split(',')[1]} : initial || null);
  const [image, setImage] = createSignal(initial?.type === 'image' ? initial.src : '');
  let picker!: HTMLDivElement;
  const [pickerTab, setPickerTab] = createSignal('emoji');
  const [busy, setBusy] = createSignal(false), [error, setError] = createSignal('');
  async function upload(file?: File) {
    if (!file) return;
    setError(''); setBusy(true);
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('Choose an image smaller than 2 MiB.');
      const bytes = new Uint8Array(await file.arrayBuffer()); let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const data = btoa(binary); setIcon({type: 'image', data}); setImage(`data:${file.type || 'image/png'};base64,${data}`); picker.hidePopover();
    } catch (cause) {setError(String(cause instanceof Error ? cause.message : cause));} finally {setBusy(false);}
  }
  return <form class="app-appearance-editor" onSubmit={event => {
    event.preventDefault(); setBusy(true); setError('');
    void props.rpc({type: 'update', id: props.app.id, name: name().trim(), icon: icon()}).then(() => props.saved()).then(props.close)
      .catch(cause => setError(String(cause instanceof Error ? cause.message : cause))).finally(() => setBusy(false));
  }}>
    <fieldset disabled={busy()}>
      <div class="app-identity-fields">
        <button type="button" class="app-icon-change" aria-label="Change app icon" onClick={() => picker.togglePopover()}>
          <span class="app-appearance-preview" aria-label="App icon preview">
            <Show when={icon()?.type === 'image'} fallback={<Show when={icon()?.type === 'emoji'} fallback={<Icon name={props.app.manifest.icon && isIconName(props.app.manifest.icon.name) ? props.app.manifest.icon.name : 'layers'} size={32}/>}><span>{(icon() as {value: string}).value}</span></Show>}><img src={image()} alt="App icon preview"/></Show>
          </span><span>Change</span>
        </button>
        <Field label="App name">{field => <Input {...field} aria-label="App name" value={name()} onInput={event => setName(event.currentTarget.value)} required maxlength={100}/>}</Field>
      </div>
      <div ref={picker} popover="auto" class="app-icon-picker">
        <div class="app-icon-actions" aria-label="Icon type"><Button variant="ghost" aria-pressed={pickerTab() === 'emoji'} onClick={() => setPickerTab('emoji')}>Emoji</Button><Button variant="ghost" aria-pressed={pickerTab() === 'image'} onClick={() => setPickerTab('image')}>Image</Button></div>
        <Show when={pickerTab() === 'emoji'} fallback={<div class="app-image-options">
          <label class="app-image-upload">Upload an image<input aria-label="App image" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" onChange={event => void upload(event.currentTarget.files?.[0])}/></label>
          <small>PNG, JPEG, WebP, GIF or AVIF · up to 2 MiB.</small>
        </div>}>
          <EmojiPicker label="App emoji" value={icon()?.type === 'emoji' ? (icon() as {value: string}).value : ''} onChange={value => {setIcon(value ? {type: 'emoji', value} : null); picker.hidePopover();}}/>
        </Show>
        <Button variant="ghost" onClick={() => {setIcon(null); picker.hidePopover();}}>Use default icon</Button>
      </div>
      <p class="app-appearance-description">Changes apply everywhere this app is used.</p>
      <div class="app-appearance-footer"><Button type="submit" variant="primary" disabled={!name().trim()}>{busy() ? 'Saving…' : 'Save changes'}</Button></div>
    </fieldset>
    <Show when={error()}><p role="alert">{error()}</p></Show>
  </form>;
}
