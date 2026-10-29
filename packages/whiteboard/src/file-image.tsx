import {createResource, Show} from 'solid-js';
import type {Asset} from './model';
import type {FileResolver} from './files';
import {ImageViewer} from './image-viewer';

export function FileImage(props: {asset?: Asset; resolveFile?: FileResolver; alt: string; expanded?: boolean; onClose?: () => void; onRatio?: (ratio: number) => void}) {
  const [src] = createResource(() => props.asset && JSON.stringify([props.asset.id, 'sha256' in props.asset ? props.asset.sha256 : props.asset.data]), async () => {
    const asset = props.asset!;
    const data = asset.data || await props.resolveFile?.(asset.id);
    if (!data) throw new Error('Image file is unavailable');
    return data;
  });
  return <Show when={!src.error} fallback={<div role="alert">{String(src.error?.message || src.error)}<Show when={props.expanded}><button onClick={props.onClose}>Close image</button></Show></div>}>
    <Show when={src()} fallback={<Show when={props.expanded}><div role="status">Loading image… <button onClick={props.onClose}>Close image</button></div></Show>}>{value => props.expanded ? <ImageViewer src={value()} alt={props.alt} onClose={() => props.onClose?.()}/> :
      <img class="wb-card-image" draggable={false} src={value()} alt={props.alt} onLoad={event => {
        const img = event.currentTarget; if (img.naturalHeight) props.onRatio?.(img.naturalWidth / img.naturalHeight);
      }}/>}</Show>
  </Show>;
}
