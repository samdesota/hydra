import {For, Show, createMemo, createSignal, createUniqueId} from 'solid-js';
import {Button, Icon, Input} from './design-system';
import {isBoardEmoji} from '../../whiteboard/src/model';

const choices = [
  ['🏠', 'Home house'], ['💼', 'Work briefcase'], ['❤️', 'Love heart'], ['⭐', 'Star favorite'],
  ['🌱', 'Plant growth'], ['📚', 'Books reading study'], ['🔬', 'Science research'], ['🎨', 'Art design palette'],
  ['💻', 'Computer coding'], ['🚀', 'Rocket launch'], ['🎵', 'Music note'], ['🎮', 'Games controller'],
  ['☕', 'Coffee break'], ['🌍', 'Earth world travel'], ['✈️', 'Airplane vacation'], ['🏖️', 'Beach holiday'],
  ['🌙', 'Moon night'], ['☀️', 'Sun day'], ['🌈', 'Rainbow'], ['🔥', 'Fire'],
  ['💡', 'Idea light bulb'], ['📝', 'Notes writing'], ['📷', 'Camera photography'], ['🎬', 'Movie cinema'],
  ['🍕', 'Pizza food'], ['🥑', 'Avocado cooking'], ['🏃', 'Running fitness'], ['⚽', 'Soccer sport'],
  ['🐱', 'Cat pet'], ['🐶', 'Dog pet'], ['🦊', 'Fox'], ['🦋', 'Butterfly'],
  ['🌸', 'Flower blossom'], ['🌲', 'Tree nature'], ['⛰️', 'Mountain outdoors'], ['🪐', 'Planet space'],
  ['💜', 'Purple heart'], ['💙', 'Blue heart'], ['💚', 'Green heart'], ['😊', 'Smile happy'],
  ['🎯', 'Target goals'], ['🧠', 'Brain learning'], ['🛠️', 'Tools building'], ['🔒', 'Lock private'],
  ['📅', 'Calendar planning'], ['💰', 'Money finance'], ['🛒', 'Shopping cart'], ['🎁', 'Gift presents'],
];

export function EmojiPicker(props: {label?: string; value: string; onChange: (value: string) => void}) {
  const id = createUniqueId();
  const [search, setSearch] = createSignal('');
  const matches = createMemo(() => {
    const query = search().trim();
    if (query && isBoardEmoji(query)) return [[query, 'Use this emoji']];
    return choices.filter(([emoji, name]) => `${emoji} ${name}`.toLowerCase().includes(query.toLowerCase()));
  });
  function move(event: KeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const buttons = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button')];
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault(); event.stopPropagation();
    const offset = event.key === 'ArrowUp' ? -8 : event.key === 'ArrowDown' ? 8 : event.key === 'ArrowLeft' ? -1 : 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + offset + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
  return <div class="emoji-picker">
    <div class="emoji-heading"><label for={id}>{props.label || 'Workspace icon'}</label>
      <Button size="sm" variant="ghost" aria-pressed={!props.value} onClick={() => props.onChange('')}><Icon name="grid" size={14}/>Default icon</Button>
    </div>
    <Input id={id} type="search" leadingIcon="search" placeholder="Search or paste any emoji…" value={search()}
      onInput={event => setSearch(event.currentTarget.value)} onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); if (matches().length === 1) props.onChange(matches()[0][0]); }
      }}/>
    <div class="emoji-choices" role="group" aria-label="Emoji icons" onKeyDown={move}>
      <For each={matches()}>{([emoji, name]) => <button type="button" title={name} aria-label={name}
        aria-pressed={props.value === emoji} onClick={() => props.onChange(emoji)}>{emoji}</button>}</For>
    </div>
    <Show when={!matches().length}><p class="emoji-empty" role="status">No matches. Try another name or paste an emoji.</p></Show>
  </div>;
}
