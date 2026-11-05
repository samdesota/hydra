import {hasSpellingMarker} from '../../agents/src/spelling-target';
import {spellingTarget, replaceSpelling} from './spelling';
import {parseEditorMarkdown, tableParagraphs} from './table-paragraphs';
import {addTableRow, backspaceTableRow, changeColumn, removeTableRow, tableCell} from './markdown-table';
import {tableColumnButtons} from './table-column-buttons';
import {createEffect, onCleanup, onMount} from 'solid-js';
import {insertMarkdown, type MarkdownControls} from './markdown-insert';
import {Slice} from 'prosemirror-model';
import {EditorState, TextSelection} from 'prosemirror-state';
import {EditorView} from 'prosemirror-view';
import {parser, serializer, schema} from './markdown-schema';
import {InputRule, inputRules, wrappingInputRule, textblockTypeInputRule, undoInputRule} from 'prosemirror-inputrules';
import {keymap} from 'prosemirror-keymap';
import {baseKeymap, chainCommands, toggleMark} from 'prosemirror-commands';
import {history, undo, redo, closeHistory} from 'prosemirror-history';
import {splitListItem, liftListItem, sinkListItem} from 'prosemirror-schema-list';

function markRule(pattern: RegExp, name: string) {
  return new InputRule(pattern, (state, match, start, end) => {
    const text = match[1];
    return state.tr.delete(start, end).insertText(text, start)
      .addMark(start, start + text.length, schema.marks[name].create()).removeStoredMark(schema.marks[name]);
  });
}

export function RichMarkdown(props: {text: string; onChange: (text: string) => void; onReady?: (controls: MarkdownControls | undefined) => void}) {
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  let local = props.text;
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
        keymap({'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo, Backspace: chainCommands(backspaceTableRow, undoInputRule),
          'Mod-b': toggleMark(schema.marks.strong), 'Mod-i': toggleMark(schema.marks.em),
          Enter: chainCommands(addTableRow, splitListItem(schema.nodes.list_item)), Tab: sinkListItem(schema.nodes.list_item), 'Shift-Tab': liftListItem(schema.nodes.list_item)}),
        keymap(baseKeymap), history(), tableParagraphs(),
      ]}),
      attributes: {class: 'wb-markdown wb-rich-editor', spellcheck: 'true', role: 'textbox', 'aria-label': 'Markdown card', 'aria-multiline': 'true', 'data-placeholder': 'Write a thought…'},
      dispatchTransaction(transaction) {
        view!.updateState(view!.state.apply(transaction));
        if (transaction.docChanged) {local = serializer.serialize(view!.state.doc); props.onChange(local);}
      },
      // Read plain Markdown from the clipboard without parsing arbitrary HTML in Hydra's privileged shell.
      handleDOMEvents: {paste(editor, event) {
        const text = event.clipboardData?.getData('text/plain');
        if (text === undefined) return false;
        event.preventDefault();
        editor.dispatch(closeHistory(editor.state.tr).replaceSelection(new Slice(parser.parse(text)!.content, 0, 0)).scrollIntoView());
        return true;
      }},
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
      if (position) view!.dispatch(view!.state.tr.setSelection(TextSelection.near(view!.state.doc.resolve(position.pos))));
      view!.focus();
    }, insert(value) {
      view!.dispatch(insertMarkdown(view!.state, value));
      view!.focus();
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
    if (view && text !== local && !view.hasFocus()) {
      local = text;
      view.updateState(EditorState.create({doc: parseEditorMarkdown(text), plugins: view.state.plugins}));
    }
  });
  onCleanup(() => {props.onReady?.(undefined); view?.destroy();});
  return <div class="wb-rich-host" ref={host}/>;
}
