import {render} from 'solid-js/web';
import {Whiteboard} from '../src/editor';
import {boardSchema} from '../src/model';
const board = boardSchema.parse(await fetch('/board.json').then(response => response.json()));
render(() => <Whiteboard board={board} readonly/>, document.getElementById('viewer')!);
