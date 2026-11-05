import {render} from 'solid-js/web';
import {createSignal} from 'solid-js';
import {Whiteboard} from '../src/editor';
import {boardSchema} from '../src/model';
import {configureAgentTransport} from '../../agents/src/client';
import {checkSpelling} from '../../agents/src/spelling';
// A website fixture cannot access privileged native markers. Simulate the
// marker bridge here; spelling-live exercises the real bridge in the shell.
document.hydraHasSpellingMarker = range => range.toString() === 'volenteer';
// Only inference is mocked: exercise the real client polling and editor/menu.
declare global {interface Window {spellingAuthError?: boolean}}
let word = '', polls = 0;
configureAgentTransport({async request<T>(path: string, body?: any): Promise<T> {
  if (body?.cancel) return {status: 'cancelled'} as T;
  if (path === '/spelling') {word = body.word; polls = 0; return {id: 'fixture'} as T;}
  if (++polls < 4) return {status: 'pending'} as T;
  if (window.spellingAuthError) return {status: 'error', code: 'authentication'} as T;
  return {status: 'done', corrections: word === 'volenteer' ? ['volunteer', 'volunteers', 'volunteered'] : []} as T;
}});
const initial = boardSchema.parse({version: 1, id: crypto.randomUUID(), title: 'Spelling correction', createdAt: Date.now(), updatedAt: Date.now(), cards: [{id: crypto.randomUUID(), kind: 'markdown', x: 80, y: 60, width: 580, height: 310, content: '# Volunteer in the park\n\nI could **volenteer** at Prospect Park, or volenteer elsewhere.'}], assets: []});
function Fixture() {
  const [board, setBoard] = createSignal(initial);
  return <Whiteboard board={board()} checkSpelling={checkSpelling} onChange={async change => {if (change.type === 'removeCard') setBoard(value => ({...value, cards: value.cards.filter(card => card.id !== change.cardId)}));}} onPatch={async (id, patch) => {setBoard(value => ({...value, cards: value.cards.map(card => card.id === id ? {...card, ...patch} : card)}));}} onDelete={id => setBoard(value => ({...value, cards: value.cards.filter(card => card.id !== id)}))}/>;
}
render(Fixture, document.getElementById('viewer')!);
