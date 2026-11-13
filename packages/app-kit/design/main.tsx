import {render} from 'solid-js/web';
import {createSignal, For, Index, Show, onCleanup} from 'solid-js';
import {applyTheme, Checkbox, Segmented} from '../ui/index.ts';
import {demos} from './demos.tsx';
import './gallery.css';

// Design sandbox: every demo is rendered in frames of typical app widths so
// layouts can be reviewed at sidebar and whiteboard-card sizes in both themes.
// URL hash: #<demo>?theme=light|dark|both&hue=250&widths=360,480,640

const allWidths = [360, 480, 640, 800];
function readHash() {
  const [id, query = ''] = location.hash.slice(1).split('?');
  const params = new URLSearchParams(query);
  const widths = (params.get('widths') || '360,480,640').split(',').map(Number).filter(width => allWidths.includes(width));
  const hue = Number(params.get('hue'));
  return {id: demos.some(demo => demo.id === id) ? id! : demos[0]!.id, theme: params.get('theme') || 'light',
    hue: Number.isFinite(hue) && params.has('hue') ? hue : 250, widths: widths.length ? widths : [360, 480, 640]};
}

function Gallery() {
  const initial = readHash();
  const [id, setId] = createSignal(initial.id);
  const [theme, setTheme] = createSignal(initial.theme);
  const [hue, setHue] = createSignal(initial.hue);
  const [widths, setWidths] = createSignal(initial.widths);
  const sync = () => {
    const next = `#${id()}?theme=${theme()}&hue=${hue()}&widths=${widths().join(',')}`;
    if (location.hash !== next) history.replaceState(null, '', next);
    applyTheme({mode: theme() === 'dark' ? 'dark' : 'light', hue: hue()});
  };
  const onHash = () => {const value = readHash(); setId(value.id); setTheme(value.theme); setHue(value.hue); setWidths(value.widths); sync();};
  window.addEventListener('hashchange', onHash); onCleanup(() => window.removeEventListener('hashchange', onHash));
  const update = (action: () => void) => {action(); sync();};
  sync();
  const demo = () => demos.find(item => item.id === id())!;
  const themes = () => theme() === 'both' ? ['light', 'dark'] : [theme()];
  const groups = [...new Set(demos.map(item => item.group))];
  return <div class="g-page">
    <aside class="g-nav">
      <div class="g-brand"><strong>App design system</strong><span>Sandbox · FAC-117</span></div>
      <For each={groups}>{group => <nav aria-label={group}><h2>{group}</h2>
        <For each={demos.filter(item => item.group === group)}>{item =>
          <button type="button" aria-current={id() === item.id ? 'page' : undefined} onClick={() => update(() => setId(item.id))}>{item.title}</button>}</For>
      </nav>}</For>
    </aside>
    <main class="g-main">
      <header class="g-controls">
        <div><h1>{demo().title}</h1><p>{demo().note}</p></div>
        <div class="g-control-row">
          <Segmented label="Theme" value={theme()} onChange={value => update(() => setTheme(value))}
            options={[{value: 'light', label: 'Light', icon: 'sun'}, {value: 'dark', label: 'Dark', icon: 'moon'}, {value: 'both', label: 'Both', icon: 'layers'}]}/>
          <label class="g-hue">Hue <input type="range" min="0" max="359" value={hue()} onInput={event => update(() => setHue(Number(event.currentTarget.value)))}/><output>{hue()}</output></label>
          <div class="g-widths" role="group" aria-label="Frame widths"><For each={allWidths}>{width =>
            <Checkbox checked={widths().includes(width)} onChange={on => update(() => setWidths(list => on ? [...list, width].sort((a, b) => a - b) : list.length > 1 ? list.filter(item => item !== width) : list))}>{width}</Checkbox>}</For></div>
        </div>
      </header>
      <div class="g-frames">
        <Show when={demo()} keyed>{current => <Index each={themes()}>{mode => <div class="g-frame-row">
          <For each={widths()}>{width => <figure class="g-frame">
            <figcaption>{width}px · {mode()}</figcaption>
            <div class="g-window" data-theme={mode()} style={{width: `${width}px`}}>
              {/* Hydra's own app title bar (card header / tab toolbar); apps start below it. */}
              <div class="g-hostbar"><span>{current.icon}</span><strong>{current.app}</strong><span class="g-hostbar-controls">⤢ ×</span></div>
              <div class="g-viewport" style={{height: current.height ? `${current.height}px` : 'auto'}}>{current.render()}</div>
            </div>
          </figure>}</For>
        </div>}</Index>}</Show>
      </div>
    </main>
  </div>;
}

render(() => <Gallery/>, document.getElementById('root')!);
