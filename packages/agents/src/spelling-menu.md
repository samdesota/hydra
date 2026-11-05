# Reusing spelling in a context menu

`ContextMenu` owns popover positioning, keyboard navigation and dismissal.
`SpellingMenu` is an optional menu section. Its check function returns zero to three
corrections ranked best first; each becomes a separate replacement action. Neither depends on whiteboard cards
or ProseMirror. Consumers supply their own styles and ordinary menu actions.

Enable `spellcheck="true"` on editable prose rather than relying on the shell's default.

Use `markedSpellingSelection(range, replace)` to turn the clicked word's DOM
range into a selection. It returns nothing unless Chromium has already marked
that range as misspelled. It also returns nothing in older builds without the
native bridge. No model request is made in either case.

```tsx
const selection = markedSpellingSelection(wordRange, correction => {
  // Validate the captured range is still current, then replace through your
  // editor's undo-aware transaction API.
  editor.replaceWord(capturedRange, correction);
});

<ContextMenu x={event.clientX} y={event.clientY} label="Text options"
  close={closeMenu} class="my-menu">
  <Show when={selection}>{target =>
    <SpellingMenu selection={target()} check={checkSpelling} close={closeMenu}/>
  }</Show>
  <button role="menuitem" onClick={anotherAction}>Another action</button>
</ContextMenu>
```

RichMarkdown uses `hasSpellingMarker(range)` directly because it already captures
its own document positions and surrounding context. Its replacement transaction
rejects stale documents. Recreate the menu when the target changes so pending
requests are cancelled. Other editors should likewise preserve undo and reject
stale ranges in their replacement adapter.

The native method is restricted to `chrome://webui-browser`, rejects ranges from
other documents, and reads only spelling markers (not grammar or search marks).
It never invokes spellchecking or inference. If Chromium hasn't checked the word
yet, there is no spelling action until it has a marker.

`SpellingTextarea` connects native textarea spelling markers to the same menu and
provider settings. It is used for first prompts and follow-up messages. The
shell-only `hydraTextAreaSpellingAtPoint` bridge returns UTF-16 value offsets from
the textarea's internal editor. Replacement checks the captured draft is still
current, then uses Chromium's editing command so input events and undo work.
Unmarked text keeps the standard context menu.
