import {Show, createSignal, createUniqueId, onCleanup} from 'solid-js';
import {Icon} from './design-system';
import {EmojiPicker} from './emoji-picker';

export function WhiteboardIconPicker(props: {value: string; onChange: (emoji: string) => void}) {
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [position, setPosition] = createSignal({left: '0px', top: '0px'});
  let trigger!: HTMLButtonElement, panel!: HTMLDivElement;
  function place() {
    const bounds = trigger.getBoundingClientRect();
    setPosition({left: `${Math.max(8, Math.min(bounds.left, window.innerWidth - 356))}px`, top: `${bounds.bottom + 6}px`});
  }
  function close() {panel.hidePopover(); trigger.focus();}
  function show() {place(); panel.showPopover(); panel.querySelector('input')?.focus();}
  const reposition = () => {if (open()) place();};
  window.addEventListener('resize', reposition);
  onCleanup(() => window.removeEventListener('resize', reposition));
  return <>
    <button ref={trigger} type="button" class="whiteboard-icon-trigger" aria-label="Change whiteboard icon" aria-haspopup="dialog" aria-expanded={open()} aria-controls={id}
      onClick={() => open() ? close() : show()} onKeyDown={event => {if (event.key === 'ArrowDown') {event.preventDefault(); show();}}}>
      <Show when={props.value} fallback={<Icon name="grid" size={16}/>}><span class="whiteboard-emoji" aria-hidden="true">{props.value}</span></Show>
    </button>
    <div ref={panel} id={id} popover="auto" role="dialog" aria-label="Whiteboard icon" class="whiteboard-icon-panel" style={position()}
      onToggle={event => setOpen(event.newState === 'open')} onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape') {event.preventDefault(); close();}
      }}>
      <EmojiPicker label="Whiteboard icon" value={props.value} onChange={emoji => {props.onChange(emoji); close();}}/>
    </div>
  </>;
}
