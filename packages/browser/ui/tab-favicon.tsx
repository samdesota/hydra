import {Show, createSignal} from 'solid-js';
import {Icon} from './design-system';

export function TabFavicon(props: {url: string; src?: string}) {
  // Render internal New Tab pages with a transparent, theme-inheriting icon.
  const isNewTab = () => /^chrome:\/\/(newtab|new-tab-page)\/?(?:[?#].*)?$/.test(props.url);
  return <Show when={!isNewTab()} fallback={<Icon class="tab-mark tab-new-tab" name="new-tab" size={16}/>}>
    <Show when={props.src} keyed fallback={<Icon class="tab-mark" name="globe" size={16}/>}>
      {src => {
        // A new source gets its own error state, so navigation can recover.
        const [failed, setFailed] = createSignal(false);
        return <Show when={!failed()} fallback={<Icon class="tab-mark" name="globe" size={16}/>}>
          <img class="tab-favicon" src={src} width={16} height={16} alt="" draggable={false}
            onError={() => setFailed(true)}/>
        </Show>;
      }}
    </Show>
  </Show>;
}
