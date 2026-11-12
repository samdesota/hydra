import {Show, createContext, createEffect, createMemo, createSignal, useContext} from 'solid-js';
import {getBook} from '../../epub/src/storage';
import {Icon} from './design-system';
import {TabFavicon} from './tab-favicon';
import type {AppIcon} from '../../app-kit/src/appearance';
import {tabIconSpec} from './tab-icon-spec';

/** Live data the icon resolver needs; provided once by the shell. */
export const TabIconContext = createContext<{boardEmoji?: (id: string) => string | undefined; appIcon?: (id: string) => AppIcon | undefined}>({});

/** The icon for any tab or URL. All shell surfaces render icons through this. */
export function TabIcon(props: {url: string; favicon?: string; size?: number}) {
  const context = useContext(TabIconContext);
  // Compare by value so live inputs (favicons, titles) don't remount the icon.
  const spec = createMemo(() => tabIconSpec(props.url, context), undefined, {equals: (a, b) => JSON.stringify(a) === JSON.stringify(b)});
  const size = () => props.size ?? 16;
  return <>{(() => {
    const icon = spec();
    switch (icon.type) {
      case 'emoji': return <span class="whiteboard-emoji" aria-hidden="true">{icon.value}</span>;
      case 'glyph': return <Icon name={icon.name} size={size()}/>;
      case 'image': return <img class="tab-favicon app-icon-image" src={icon.src} width={size()} height={size()} alt="" draggable={false}/>;
      case 'book': return <BookCoverIcon id={icon.id} size={size()}/>;
      case 'web': return <TabFavicon url={icon.url} src={props.favicon}/>;
    }
  })()}</>;
}

// Covers are immutable per book id; share lookups between every surface.
const covers = new Map<string, Promise<string | undefined>>();
const coverFor = (id: string) => {
  let cover = covers.get(id);
  if (!cover) {
    cover = getBook(id).then(book => book.metadata.cover || undefined, () => {covers.delete(id); return undefined;});
    covers.set(id, cover);
  }
  return cover;
};

function BookCoverIcon(props: {id: string; size: number}) {
  const [cover, setCover] = createSignal<string>();
  createEffect(() => {
    const id = props.id;
    setCover(undefined);
    void coverFor(id).then(src => {if (props.id === id) setCover(src);});
  });
  const fallback = () => <Icon class="tab-mark" name="book" size={props.size}/>;
  return <Show when={cover()} keyed fallback={fallback()}>
    {src => {
      // A new source gets its own error state.
      const [failed, setFailed] = createSignal(false);
      return <Show when={!failed()} fallback={fallback()}>
        <img class="tab-favicon book-cover-icon" src={src} width={props.size} height={props.size} alt="" draggable={false}
          onError={() => setFailed(true)}/>
      </Show>;
    }}
  </Show>;
}
