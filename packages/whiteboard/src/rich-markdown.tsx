import {hasSpellingMarker} from '../../agents/src/spelling-target';
import {spellingTarget, replaceSpelling} from './spelling';
import {parseEditorMarkdown, tableParagraphs} from './table-paragraphs';
import {addTableRow, backspaceTableRow, changeColumn, removeTableRow, tableCell} from './markdown-table';
import {tableColumnButtons} from './table-column-buttons';
import {createEffect, onCleanup, onMount} from 'solid-js';
import {deleteImageRow, insertImages, insertMarkdown, pasteMarkdown, type MarkdownControls} from './markdown-insert';
import {dropPosition, imageView, type ImageDrag} from './markdown-image-view';
import type {ImageResolver} from './markdown-image';
import {EditorState, NodeSelection, TextSelection} from 'prosemirror-state';
import {EditorView} from 'prosemirror-view';
import {serializer, schema} from './markdown-schema';
import {InputRule, inputRules, wrappingInputRule, textblockTypeInputRule, undoInputRule} from 'prosemirror-inputrules';
import {keymap} from 'prosemirror-keymap';
import {baseKeymap, chainCommands, toggleMark} from 'prosemirror-commands';
import {history, undo, redo} from 'prosemirror-history';
import {splitListItem, liftListItem, sinkListItem} from 'prosemirror-schema-list';

function markRule(pattern: RegExp, name: string) {
  return new InputRule(pattern, (state, match, start, end) => {
    const text = match[1];
    return state.tr.delete(start, end).insertText(text, start)
      .addMark(start, start + text.length, schema.marks[name].create()).removeStoredMark(schema.marks[name]);
  });
}

// Apply the smallest replacement, keeping the caret, undo history and loaded images.
function applyOutsideText(view: EditorView, text: string) {
  const next = parseEditorMarkdown(text), {doc} = view.state;
  const start = doc.content.findDiffStart(next.content);
  if (start === null) return;
  let {a, b} = doc.content.findDiffEnd(next.content)!;
  const overlap = start - Math.min(a, b);
  if (overlap > 0) {a += overlap; b += overlap;}
  let tr = view.state.tr.replace(start, a, next.slice(start, b));
  if (!tr.doc.eq(next)) tr = view.state.tr.replaceWith(0, doc.content.size, next.content);
  view.dispatch(tr.setMeta('addToHistory', false).setMeta(outsideText, true));
}
const outsideText = 'wb-outside-text';

const SAVE_DELAY = 200;
const SAVE_PENDING = 'wb-save-pending'; // Handled by the board's `on:wb-save-pending`.

export function RichMarkdown(props: {text: string; onChange: (text: string) => void | Promise<void>; onImageDrag?: ImageDrag; onError?: (error: unknown) => void; onReady?: (controls: MarkdownControls | undefined) => void; resolveImage: ImageResolver; onImages?: (files: File[]) => void}) {
  let host!: HTMLDivElement;
  let dropLine!: HTMLDivElement;
  let view: EditorView | undefined;
  let local = props.text;
  let saved = Promise.resolve();
  // Saved text arrives after the editor may have moved on. Recognize those echoes
  // so they are not mistaken for agent edits and undo newer typing.
  const sent: string[] = [];
  // Typing saves once input pauses rather than on every keystroke.
  let queued: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Tell the board a save is queued, so its save state stays truthful while the debounce waits.
  // The board is captured while attached, so a card unmounting mid-debounce still settles its count.
  let board: Element | undefined;
  const queue = (text: string | undefined) => {
    if ((queued === undefined) !== (text === undefined)) {
      if (text !== undefined) board = host.closest('.wb') || host;
      board?.dispatchEvent(new CustomEvent(SAVE_PENDING, {bubbles: true, composed: true, detail: text !== undefined}));
    }
    queued = text;
  };
  const cancel = () => {clearTimeout(timer); timer = undefined; queue(undefined);};
  const flush = () => {
    const text = queued;
    cancel();
    if (text === undefined) return saved;
    sent.push(text); saved = Promise.resolve(props.onChange(text)); void saved.catch(error => props.onError?.(error));
    return saved;
  };
  onMount(() => {
    view = new EditorView(host, {
      state: EditorState.create({doc: parseEditorMarkdown(props.text), plugins: [
        inputRules({rules: [
          wrappingInputRule(/^\s*([-+*])\s$/, schema.nodes.bullet_list),
          wrappingInputRule(/^(\d+)\.\s$/, schema.nodes.ordered_list, match => ({order: +match[1]})),
          wrappingInputRule(/^>\s$/, schema.nodes.blockquote),
          textblockTypeInputRule(/^(#{1,6})\s$/, schema.nodes.heading, match => ({level: match[1].length})),
          textblockTypeInputRule(/^```$/, schema.nodes.code_block),
          markRule(/\*\*([^*]+)\*\*$/, 'strong'), markRule(/_([^_]+)_$/, 'em'), markRule(/`([^`]+)`$/, 'code'),
        ]}),
        keymap({'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo, Backspace: chainCommands(deleteImageRow, backspaceTableRow, undoInputRule), Delete: deleteImageRow,
          'Mod-b': toggleMark(schema.marks.strong), 'Mod-i': toggleMark(schema.marks.em),
          Enter: chainCommands(addTableRow, splitListItem(schema.nodes.list_item)), Tab: sinkListItem(schema.nodes.list_item), 'Shift-Tab': liftListItem(schema.nodes.list_item)}),
        keymap(baseKeymap), history(), tableParagraphs(),
      ]}),
      nodeViews: {image: imageView(props.resolveImage, props.onImageDrag)},
      attributes: {class: 'wb-markdown wb-rich-editor', spellcheck: 'true', role: 'textbox', 'aria-label': 'Markdown card', 'aria-multiline': 'true', 'data-placeholder': 'Write a thought…'},
      dispatchTransaction(transaction) {
        view!.updateState(view!.state.apply(transaction));
        if (transaction.docChanged && !transaction.getMeta(outsideText)) {local = serializer.serialize(view!.state.doc); queue(local); clearTimeout(timer); timer = setTimeout(flush, SAVE_DELAY);}
      },
      clipboardTextSerializer: slice => serializer.serialize(schema.nodes.doc.create(null, slice.content)),
      // Read plain Markdown from the clipboard without parsing arbitrary HTML in Hydra's privileged shell.
      handleDOMEvents: {blur() {void flush(); return false;}, paste(editor, event) {
        const images = [...event.clipboardData?.files || []].filter(file => file.type.startsWith('image/'));
        if (images.length && props.onImages) {event.preventDefault(); props.onImages(images); return true;}
        const text = event.clipboardData?.getData('text/plain');
        if (text === undefined) return false;
        event.preventDefault();
        editor.dispatch(pasteMarkdown(editor.state, text));
        return true;
      }},
      // The whiteboard viewport places dropped files; don't also paste their HTML or text.
      handleDrop: (_view, event) => !!(event as DragEvent).dataTransfer?.files.length,
      handleClick(_view, _pos, event) {if ((event.target as HTMLElement).closest('a')) {event.preventDefault(); return true;} return false;},
    });
    onCleanup(tableColumnButtons(view, host));
    props.onReady?.({spelling(x, y) {
      if (!host.contains(host.getRootNode() instanceof ShadowRoot ? (host.getRootNode() as ShadowRoot).elementFromPoint(x, y) : document.elementFromPoint(x, y))) return;
      const position = view!.posAtCoords({left: x, top: y});
      if (!position) return;
      for (const pos of [position.pos, Math.max(0, position.pos - 1)]) {
        const target = spellingTarget(view!.state.doc, pos);
        if (!target) continue;
        const start = view!.domAtPos(target.from), end = view!.domAtPos(target.to);
        const range = document.createRange();
        range.setStart(start.node, start.offset); range.setEnd(end.node, end.offset);
        if ([...range.getClientRects()].some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) && hasSpellingMarker(range)) return target;
      }
    }, correct(target, value) {
      const tr = replaceSpelling(view!.state, target, value);
      if (tr) view!.dispatch(tr);
      view!.focus();
    }, activate(x, y) {
      const position = view!.posAtCoords({left: x, top: y});
      // A click on an inactive card arrives here, not through ProseMirror's own selection.
      const {doc} = view!.state, image = position && position.inside >= 0 && doc.nodeAt(position.inside)?.type === schema.nodes.image;
      if (position) view!.dispatch(view!.state.tr.setSelection(image ? NodeSelection.create(doc, position.inside) : TextSelection.near(doc.resolve(position.pos))));
      view!.focus();
    }, insert(value) {
      view!.dispatch(insertMarkdown(view!.state, value));
      view!.focus();
    }, insertImages(images, at) {
      view!.dispatch(insertImages(view!.state, images, at));
      view!.focus();
      return flush();
    }, previewDrop(point) {
      dropLine.hidden = !point;
      if (!point) return;
      const at = dropPosition(view!, point.x, point.y), $at = view!.state.doc.resolve(at);
      const below = $at.nodeAfter && view!.nodeDOM(at) as HTMLElement | null;
      const above = $at.nodeBefore && view!.nodeDOM(at - $at.nodeBefore.nodeSize) as HTMLElement | null;
      const rect = host.getBoundingClientRect(), edge = below?.getBoundingClientRect().top ?? above?.getBoundingClientRect().bottom ?? rect.top;
      // Client rectangles include board zoom; the line is positioned inside it.
      dropLine.style.top = `${(edge - rect.top) * host.offsetHeight / rect.height}px`;
      return at;
    }, column() {
      const cell = tableCell(view!.state.selection.$from);
      return cell ? {column: cell.column, columns: cell.columns, row: cell.section === 1 ? cell.row : null} : undefined;
    }, changeColumn(action) {
      changeColumn(action)(view!.state, view!.dispatch);
      view!.focus();
    }, changeRow(action) {
      (action === 'add' ? addTableRow : removeTableRow)(view!.state, view!.dispatch);
      view!.focus();
    }});
    if (!props.text) view.focus();
  });
  createEffect(() => {
    const text = props.text;
    if (text === local) {sent.length = 0; return;}
    const echo = sent.indexOf(text);
    if (echo >= 0) {sent.splice(0, echo + 1); return;}
    if (!view || view.composing) return;
    // An outside edit replaces the document, so unsaved typing it overwrites is dropped.
    cancel(); sent.length = 0; local = text;
    applyOutsideText(view, text);
  });
  onCleanup(() => {void flush(); props.onReady?.(undefined); view?.destroy();});
  return <div class="wb-rich-host" ref={host}><div class="wb-drop-line" ref={dropLine} hidden/></div>;
}
