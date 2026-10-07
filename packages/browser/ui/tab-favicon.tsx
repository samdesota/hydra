import {Show, createSignal} from 'solid-js';
import {Icon} from './design-system';

export function TabFavicon(props: {src?: string}) {
  return <Show when={props.src} keyed fallback={<Icon class="tab-mark" name="globe" size={16}/>}>
    {src => {
      // A new source gets its own error state, so navigation can recover.
      const [failed, setFailed] = createSignal(false);
      return <Show when={!failed()} fallback={<Icon class="tab-mark" name="globe" size={16}/>}>
        <img class="tab-favicon" src={src} width={16} height={16} alt="" draggable={false}
          onError={() => setFailed(true)}/>
      </Show>;
    }}
  </Show>;
}
