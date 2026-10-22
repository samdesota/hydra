# Whiteboards

A Solid editor and read-only renderer, independent of Chromium. `src/editor.tsx`
exports `WhiteboardEditor` (repository-backed) and `Whiteboard` (document-based;
set `readonly` to hide editing and disable mutations while retaining widget
interaction and pan/zoom). Import `src/styles.css` alongside either component.

Boards contain Markdown, raster-image and HTML/CSS/JavaScript cards. Hover a card to reveal borderless edit/delete controls in its top margin.
Drag anywhere to move; click Markdown text to edit and select it until blur.
The top margin always drags. Click a code preview to interact with its widget.
Use the corner to resize, or focus the card/resize control and use arrow keys.
Double-click empty canvas to create a Markdown card; right-click for the card menu.
Markdown cards use ProseMirror for inline rich-text editing and save automatically.
Heading/list prefixes and bold, italic and code delimiters format as you type;
Command/Ctrl-B and -I toggle formatting, and Command/Ctrl-Z undoes edits.
Drag empty canvas or scroll to pan; use the header or Ctrl/Command-scroll to zoom.
Escape cancels an active move or resize, including after interacting with a widget.
Image cards show only the image, with hover controls and an expand button. The expanded
viewer fills the board: drag or scroll to pan, pinch or use +/− to zoom, Fit to reset,
and Escape or × to close. This view does not change the saved card.
Uploaded PNG/JPEG/GIF/WebP files are limited to 5 MB. Code previews run on Save;
external scripts, network requests, frames, forms and popups are not supported.

## Data and publication boundary

`model.ts` defines a validated version-1 JSON document, stable IDs, card geometry,
source content and embedded image assets. Export produces a portable document
without local file paths or temporary object URLs. A future publishing service
can serve a validated snapshot to the same `Whiteboard` with `readonly` enabled,
without exposing a repository or write credentials. Publication/authentication
and agent integration are deliberately not implemented.

`repository.ts` uses HyDB tables and HyApp-validated commands. It loads the latest
snapshot under a writer lock, applies each command, and publishes only after a
durable commit. Separate patch commands preserve unrelated concurrent changes.
`persistence.ts` supplies Hydra's IndexedDB/Web Locks adapter; other hosts can
supply `Persistence`. BroadcastChannel refresh is wired by the Hydra host.
Snapshots currently materialize all boards; large-board storage optimization is
future work. Closing a tab keeps its board data, like closing a document.

## Code isolation

The package accepts `previewSource(code)` as a host adapter. Standalone web hosts
can use the default sandboxed data URL if their CSP permits it. Hydra instead
uses `chrome-untrusted://hydra-whiteboard-preview/`, served by its native adapter
with a restricted response CSP and sandbox. It has no Mojo bindings. Neither
`allow-same-origin` nor parent messaging capabilities are granted. Markdown is
rendered as text/DOM from tokens, never inserted as HTML into the shell.

Hydra saves board URLs in its existing workspace-tab table. The controller treats
those URLs as shell documents rather than navigating native tabs. The new-tab
arrow creates a board, commits it, then creates its workspace tab. Board titles
are resolved from the board repository. Tab movement and workspace removal use
the existing workspace commands.

## Checks

- `npm run typecheck --workspace=@hydra/whiteboard`
- `npm run test --workspace=@hydra/whiteboard`
- `npm run test --workspace=@hydra/browser`
- `npm run ui`
- `npm run test:whiteboard --workspace=@hydra/browser`

The interaction test uses isolated headless Hydra and retains PNGs, browser logs,
and results under `.logs/whiteboard-*`. The binary **must include this worktree's
native preview-source change**; a prior binary can render the editor but cannot
verify code execution. Set `HYDRA_TEST_BINARY` to that binary's absolute path.
