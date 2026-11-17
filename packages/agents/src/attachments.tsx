import {For, Show, createResource, createSignal} from 'solid-js';
import {createStore, produce} from 'solid-js/store';
import {api} from './client';
import {Icon} from '../../browser/ui/design-system/icons';
import type {Attachment} from './types';

export const MAX_ATTACHMENTS = 10, MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
// Raw bytes per bridge request; base64 keeps each message well under the native 512 KiB limit.
const UPLOAD_PAGE = 192 * 1024;
const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const isImage = (file: {mimeType: string}) => imageTypes.includes(file.mimeType);
export function formatSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
const extension = (name: string) => /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1].toUpperCase() || 'FILE';
function base64(bytes: Uint8Array) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

// The shell's CSP allows data: images but not blob: URLs.
const dataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string); reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});
// Images the user sent from this renderer, so their own cards and lightbox never
// round-trip the bytes they just uploaded.
const localFiles = new Map<string, string>();
const thumbnails = new Map<string, Promise<string>>();
const originals = new Map<string, Promise<string>>();
function thumbnail(sessionId: string, file: Attachment) {
  const local = localFiles.get(file.id);
  if (local) return Promise.resolve(local);
  const key = `${sessionId}/${file.id}`;
  if (!thumbnails.has(key)) thumbnails.set(key, api<{mimeType: string; base64: string}>(`/sessions/${sessionId}/attachments/${file.id}/thumbnail`)
    .then(page => `data:${page.mimeType};base64,${page.base64}`).catch(error => {thumbnails.delete(key); throw error;}));
  return thumbnails.get(key)!;
}
function original(sessionId: string, file: Attachment) {
  const local = localFiles.get(file.id);
  if (local) return Promise.resolve(local);
  const key = `${sessionId}/${file.id}`;
  if (!originals.has(key)) originals.set(key, (async () => {
    const parts: BlobPart[] = [];
    let offset = 0, size = Infinity;
    while (offset < size) {
      const page = await api<{base64: string; next: number; size: number}>(`/sessions/${sessionId}/attachments/${file.id}?offset=${offset}`);
      parts.push(Uint8Array.from(atob(page.base64), c => c.charCodeAt(0)));
      if (page.next === offset) break;
      offset = page.next; size = page.size;
    }
    return dataUrl(new Blob(parts, {type: file.mimeType}));
  })().catch(error => {originals.delete(key); throw error;}));
  return originals.get(key)!;
}

type Draft = Attachment & {file: File; preview?: string; status: 'uploading' | 'ready' | 'failed'; progress: number; error: string};
// Files attached in a composer. Uploads start immediately so sending is quick;
// the worker keeps them staged until a turn claims them.
export function composerAttachments(onError: (message: string) => void) {
  const [items, setItems] = createStore<Draft[]>([]);
  const update = (id: string, change: (draft: Draft) => void) => setItems(draft => draft.id === id, produce(change));
  async function upload(draft: Draft) {
    try {
      const bytes = new Uint8Array(await draft.file.arrayBuffer());
      for (let offset = 0; offset < bytes.length || offset === 0; offset += UPLOAD_PAGE) {
        if (!items.some(item => item.id === draft.id)) return;
        await api('/attachments/upload', {id: draft.id, offset, data: base64(bytes.subarray(offset, offset + UPLOAD_PAGE))});
        update(draft.id, item => {item.progress = Math.min(1, (offset + UPLOAD_PAGE) / Math.max(1, bytes.length));});
        if (!bytes.length) break;
      }
      update(draft.id, item => {item.status = 'ready';});
    } catch (error) {update(draft.id, item => {item.status = 'failed'; item.error = String(error);});}
  }
  function add(files: Iterable<File>) {
    const added: Draft[] = [];
    for (const file of files) {
      if (items.length + added.length >= MAX_ATTACHMENTS) {onError(`Attach up to ${MAX_ATTACHMENTS} files per message.`); break;}
      if (file.size > MAX_ATTACHMENT_BYTES) {onError(`${file.name} is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`); continue;}
      const mimeType = /^[\w.+-]+\/[\w.+-]+$/.test(file.type) ? file.type : '';
      added.push({id: crypto.randomUUID(), name: file.name || 'Pasted file', mimeType, size: file.size, file,
        status: 'uploading', progress: 0, error: ''});
    }
    if (!added.length) return;
    setItems(list => [...list, ...added]);
    for (const draft of added) {
      void upload(draft);
      if (isImage(draft)) void dataUrl(draft.file).then(url => update(draft.id, item => {item.preview = url;}), () => {});
    }
  }
  function remove(id: string) {
    setItems(list => list.filter(item => item.id !== id));
  }
  return {
    items, add, remove,
    uploading: () => items.some(item => item.status === 'uploading'),
    failed: () => items.some(item => item.status === 'failed'),
    payload: (): Attachment[] => items.map(({id, name, mimeType, size}) => ({id, name, mimeType, size})),
    // After a send succeeds, the sent copies render from these local blobs.
    sent(ids: string[]) {
      for (const item of items) if (ids.includes(item.id) && item.preview) localFiles.set(item.id, item.preview);
      setItems(list => list.filter(item => !ids.includes(item.id)));
    },
  };
}
export type ComposerAttachments = ReturnType<typeof composerAttachments>;

// Paste and drop handlers for a composer form.
export function attachmentEvents(attachments: ComposerAttachments, disabled: () => boolean) {
  const [dragging, setDragging] = createSignal(false);
  const hasFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files');
  return {
    dragging,
    onPaste(event: ClipboardEvent) {
      const files = [...event.clipboardData?.files || []];
      if (!files.length || disabled()) return;
      event.preventDefault(); attachments.add(files);
    },
    onDragOver(event: DragEvent) {if (!hasFiles(event) || disabled()) return; event.preventDefault(); setDragging(true);},
    onDragLeave(event: DragEvent) {if (!(event.currentTarget as Node).contains(event.relatedTarget as Node | null)) setDragging(false);},
    onDrop(event: DragEvent) {
      setDragging(false);
      if (!hasFiles(event) || disabled()) return;
      event.preventDefault(); attachments.add([...event.dataTransfer!.files]);
    },
  };
}

export function AttachButton(props: {attachments: ComposerAttachments; disabled?: boolean}) {
  let input!: HTMLInputElement;
  return <>
    <input ref={input} type="file" multiple hidden aria-hidden="true" tabIndex={-1} onChange={event => {props.attachments.add([...event.currentTarget.files || []]); event.currentTarget.value = '';}}/>
    <button type="button" class="attach-button" aria-label="Attach images or files" title="Attach images or files" disabled={props.disabled} onClick={() => input.click()}><Icon name="paperclip" size={16}/></button>
  </>;
}

function FileCard(props: {name: string; mimeType: string; size: number}) {
  return <span class="attachment-file"><span class="attachment-file-icon"><Icon name="file" size={18}/><small>{extension(props.name)}</small></span>
    <span class="attachment-file-text"><span class="attachment-name">{props.name}</span><small>{formatSize(props.size)}</small></span></span>;
}

// Cards above the composer textarea. Each one can be removed; images open larger.
export function ComposerAttachmentList(props: {attachments: ComposerAttachments}) {
  const [viewing, setViewing] = createSignal<number>();
  const images = () => props.attachments.items.filter(isImage);
  return <Show when={props.attachments.items.length}>
    <ul class="attachment-list composer-attachments" aria-label="Attachments">
      <For each={props.attachments.items}>{item => <li class="attachment-card" classList={{'is-image': isImage(item), 'is-failed': item.status === 'failed'}} title={item.error || item.name}>
        <Show when={isImage(item)} fallback={<FileCard {...item}/>}>
          <button type="button" class="attachment-thumb" aria-label={`View ${item.name}`} onClick={() => setViewing(images().findIndex(image => image.id === item.id))}>
            <Show when={item.preview} fallback={<span class="attachment-thumb-placeholder"><Icon name="image" size={18}/></span>}><img src={item.preview} alt={item.name}/></Show></button>
        </Show>
        <Show when={item.status === 'uploading'}><span class="attachment-progress" role="progressbar" aria-label={`Uploading ${item.name}`} aria-valuenow={Math.round(item.progress * 100)}><span style={{width: `${item.progress * 100}%`}}/></span></Show>
        <Show when={item.status === 'failed'}><span class="attachment-error">Upload failed</span></Show>
        <button type="button" class="attachment-remove" aria-label={`Remove ${item.name}`} title="Remove" onClick={() => props.attachments.remove(item.id)}><Icon name="close" size={10}/></button>
      </li>}</For>
    </ul>
    <Show when={viewing() !== undefined}><Lightbox images={images().map(image => ({name: image.name, url: () => image.preview ? Promise.resolve(image.preview) : dataUrl(image.file)}))} index={viewing()!} onClose={() => setViewing()}/></Show>
  </Show>;
}

function Thumbnail(props: {sessionId: string; file: Attachment}) {
  const [url] = createResource(() => thumbnail(props.sessionId, props.file));
  return <Show when={url()} fallback={<span class="attachment-thumb-placeholder" aria-busy={url.loading}><Icon name="image" size={18}/></span>}><img src={url()} alt={props.file.name}/></Show>;
}
// Cards above a sent message.
export function TurnAttachments(props: {sessionId: string; files: Attachment[]}) {
  const [viewing, setViewing] = createSignal<number>();
  const images = () => props.files.filter(isImage);
  return <>
    <ul class="attachment-list turn-attachments" aria-label="Attachments">
      <For each={props.files}>{file => <li class="attachment-card" classList={{'is-image': isImage(file)}} title={file.name}>
        <Show when={isImage(file)} fallback={<FileCard {...file}/>}>
          <button type="button" class="attachment-thumb" aria-label={`View ${file.name}`} onClick={() => setViewing(images().findIndex(image => image.id === file.id))}><Thumbnail sessionId={props.sessionId} file={file}/></button>
        </Show>
      </li>}</For>
    </ul>
    <Show when={viewing() !== undefined}><Lightbox images={images().map(file => ({name: file.name, url: () => original(props.sessionId, file)}))} index={viewing()!} onClose={() => setViewing()}/></Show>
  </>;
}

export function Lightbox(props: {images: {name: string; url: () => Promise<string>}[]; index: number; onClose: () => void}) {
  const [index, setIndex] = createSignal(props.index);
  const current = () => props.images[index()];
  const [url] = createResource(current, image => image.url());
  const step = (delta: number) => setIndex(value => (value + delta + props.images.length) % props.images.length);
  let dialog!: HTMLDialogElement;
  return <dialog ref={element => {dialog = element; queueMicrotask(() => element.isConnected && !element.open && element.showModal());}} class="attachment-lightbox" aria-label={`Image viewer: ${current()?.name}`}
    onClose={() => props.onClose()} onClick={event => {if (event.target === dialog || (event.target as HTMLElement).classList.contains('attachment-lightbox-stage')) dialog.close();}}
    onKeyDown={event => {if (event.key === 'ArrowLeft') step(-1); else if (event.key === 'ArrowRight') step(1);}}>
    <header><span class="attachment-name">{current()?.name}</span><Show when={props.images.length > 1}><small>{index() + 1} / {props.images.length}</small></Show>
      <button type="button" class="attachment-lightbox-close" aria-label="Close image viewer" onClick={() => dialog.close()}><Icon name="close" size={14}/></button></header>
    <div class="attachment-lightbox-stage">
      <Show when={props.images.length > 1}><button type="button" class="attachment-lightbox-step previous" aria-label="Previous image" onClick={() => step(-1)}><Icon name="back" size={18}/></button></Show>
      <Show when={url()} fallback={<p class="muted">{url.error ? 'Could not load this image.' : 'Loading…'}</p>}><img src={url()} alt={current()?.name}/></Show>
      <Show when={props.images.length > 1}><button type="button" class="attachment-lightbox-step next" aria-label="Next image" onClick={() => step(1)}><Icon name="chevron" size={18}/></button></Show>
    </div>
  </dialog>;
}
