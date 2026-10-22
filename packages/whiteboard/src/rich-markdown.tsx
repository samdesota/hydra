import {createEffect, onCleanup, onMount} from 'solid-js';
import {Slice} from 'prosemirror-model';
import {EditorState, TextSelection} from 'prosemirror-state';
import {EditorView} from 'prosemirror-view';
import {defaultMarkdownParser as parser, defaultMarkdownSerializer as serializer, schema} from 'prosemirror-markdown';
import {InputRule, inputRules, wrappingInputRule, textblockTypeInputRule, undoInputRule} from 'prosemirror-inputrules';
import {keymap} from 'prosemirror-keymap';
import {baseKeymap, toggleMark} from 'prosemirror-commands';
import {history, undo, redo, closeHistory} from 'prosemirror-history';
import {splitListItem, liftListItem, sinkListItem} from 'prosemirror-schema-list';

function markRule(pattern: RegExp, name: string) {
  return new InputRule(pattern, (state, match, start, end) => {
    const text = match[1];
    return state.tr.delete(start, end).insertText(text, start)
      .addMark(start, start + text.length, schema.marks[name].create()).removeStoredMark(schema.marks[name]);
  });
}

export function RichMarkdown(props: {text: string; onChange: (text: string) => void; onReady?: (activate: (x: number, y: number) => void) => void}) {
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  let local = props.text;
  onMount(() => {
    view = new EditorView(host, {
      state: EditorState.create({doc: parser.parse(props.text), plugins: [
        inputRules({rules: [
          wrappingInputRule(/^\s*([-+*])\s$/, schema.nodes.bullet_list),
          wrappingInputRule(/^(\d+)\.\s$/, schema.nodes.ordered_list, match => ({order: +match[1]})),
          wrappingInputRule(/^>\s$/, schema.nodes.blockquote),
          textblockTypeInputRule(/^(#{1,6})\s$/, schema.nodes.heading, match => ({level: match[1].length})),
          textblockTypeInputRule(/^```$/, schema.nodes.code_block),
          markRule(/\*\*([^*]+)\*\*$/, 'strong'), markRule(/_([^_]+)_$/, 'em'), markRule(/`([^`]+)`$/, 'code'),
        ]}),
        keymap({'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo, Backspace: undoInputRule,
          'Mod-b': toggleMark(schema.marks.strong), 'Mod-i': toggleMark(schema.marks.em),
          Enter: splitListItem(schema.nodes.list_item), Tab: sinkListItem(schema.nodes.list_item), 'Shift-Tab': liftListItem(schema.nodes.list_item)}),
        keymap(baseKeymap), history(),
      ]}),
      attributes: {class: 'wb-markdown wb-rich-editor', role: 'textbox', 'aria-label': 'Markdown card', 'aria-multiline': 'true', 'data-placeholder': 'Write a thought…'},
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
    props.onReady?.((x, y) => {
      const position = view!.posAtCoords({left: x, top: y});
      if (position) view!.dispatch(view!.state.tr.setSelection(TextSelection.near(view!.state.doc.resolve(position.pos))));
      view!.focus();
    });
    if (!props.text) view.focus();
  });
  createEffect(() => {
    const text = props.text;
    if (view && text !== local && !view.hasFocus()) {
      local = text;
      view.updateState(EditorState.create({doc: parser.parse(text), plugins: view.state.plugins}));
    }
  });
  onCleanup(() => view?.destroy());
  return <div class="wb-rich-host" ref={host}/>;
}
