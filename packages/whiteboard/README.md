# Whiteboards

A Solid editor and read-only renderer, independent of Chromium. `src/editor.tsx`
exports `WhiteboardEditor` (repository-backed) and `Whiteboard` (document-based;
set `readonly` to hide editing and disable mutations while retaining widget
interaction and pan/zoom). Import `src/styles.css` alongside either component.

Boards contain Markdown, raster-image, HTML/CSS/JavaScript agent conversation and browser cards. Hover a card to reveal borderless edit/delete controls in its top margin.
Drag a card to move it; click Markdown text to edit and select it until blur.
The top margin always drags. Click a code preview to interact with its widget.
Use the corner to resize, or focus the card/resize control and use arrow keys.
Notes have no minimum size. Click a card’s top margin to select it, then press
Delete or Backspace to delete it. These keys in a text editor only edit text.
Double-click empty canvas to create a Markdown card; right-click for the card menu.
Markdown cards use ProseMirror for inline rich-text editing and save automatically.
Heading/list prefixes and bold, italic and code delimiters format as you type;
Command/Ctrl-B and -I toggle formatting, and Command/Ctrl-Z undoes edits.
Drag empty canvas to select intersecting cards; Shift extends the selection.
Drag any selected card to move the selection, or press Delete/Backspace to remove it.
Press **Command-G** to group two or more ungrouped cards.
Edit the group's title directly; drag its handle, heading background, or border to move all members.
Clear selection with Escape before moving an individual member. The frame follows members' positions
and sizes. **Command-Shift-G** (or **Ungroup**) removes selected group frames while keeping their cards. The group’s delete button offers to keep or delete its items.
Drop a card fully inside a group to add it; cards from other groups transfer membership. Partial overlap or dropping outside leaves membership unchanged. Individual cards remain movable; moving a whole group does not merge groups.
Right-click a card to **Delete card** or **Remove from group** without moving it. Groups are non-nested and persisted.
Hold Command and move two fingers to pan; spread or pinch them while moving to pan and zoom together on macOS. Other hosts retain Command-scroll and Command-pinch, and the header zoom buttons remain available. Both components follow the same starting finger positions: midpoint movement pans at a fixed sensitivity, and separation changes beyond a 10% dead zone zoom continuously without switching pan speed. Returning inside the dead zone restores the starting zoom. Raw gestures stop when fingers lift; native momentum is suppressed to avoid duplicate movement.
Escape cancels an active move or resize, including after interacting with a widget.
Image cards show only the image, with hover controls and an expand button. The expanded
viewer fills the board: drag or scroll to pan, pinch or use +/− to zoom, Fit to reset,
and Escape or × to close. This view does not change the saved card.
Uploaded PNG/JPEG/GIF/WebP files are limited to 5 MB. Code previews run on Save;
external scripts, network requests, frames, forms and popups are not supported.

## Browsers

Click a web link in a whiteboard to choose **Open in new tab** or **Place on whiteboard**. Placement switches to a crosshair: drag on the canvas to set the pane’s position and size, press Enter for a default size, or Escape to cancel. Markdown, conversations, sandboxed HTML previews, and mounted web panes share this menu.

In Hydra, right-click empty canvas and choose **New Web Pane**, then drag to size
it or press Enter for a default size. Use the compact address field and back/forward
buttons to navigate. The shared address field displays the page title; click it
to edit the URL, search Google, or choose local history and bookmarks. Explicit
URLs appear first in the suggestions. Use arrow keys and Enter to choose, or
Escape to return to the title. Scroll or pinch over the page to navigate its contents. Hold Command to pan or
zoom the whiteboard instead. Drag the left edge of the URL bar to move the
card and use the corner to resize it. Native pages retain their history and form state when switching boards.
Deleting the card closes its page. URLs and geometry are saved with the board;
read-only standalone viewers show a URL placeholder. Browser surfaces use atomic
DOM moves (`moveBefore`) to preserve Chromium's embedding connector when mounting
and parking; ordinary append/remove operations must not be used for live surfaces.

## Conversations

In Hydra, right-click empty canvas and choose **New conversation**, then drag a
rectangle to size it. Enter places a default viewport at the menu location;
Escape cancels. Move and resize it like other cards. Scroll over a conversation to scroll its contents without activating it first.
Hold Command while scrolling to pan the whiteboard, or while pinching to zoom
the whiteboard around the pointer. Without Command, browser panes scroll and
pinch-zoom their own pages. Drag panel headers to move cards. Model/folder setup, streaming, Stop, and lazy history use the existing
agent UI. Closing a board does not stop its turns. Deleting the card preserves
session history, but revokes its whiteboard reads; subsequent turns report the
missing placement. Imported/exported placeholders cannot start conversations.

The browser supplies a conversation renderer to keep the standalone whiteboard
package independent of agent execution. Local edits are flushed before sending.
The worker validates and persists the session/board/card binding, adds a fresh,
bounded spatial overview (including the agent card’s full bounds) to every provider
turn, and exposes index, card-text and image reads plus card create/update/delete
tools scoped to that board. Agents can edit Markdown notes, HTML/code and image
cards, including their positions and sizes; conversation cards cannot be mutated.
Writes revalidate the conversation binding transactionally, persist through the
shared store, and appear through normal frontend synchronization. Reads include offscreen cards
and retrieve current saved content. Large indexes/text are paginated; other
conversation cards expose titles only, not private transcripts. Images require
a vision-capable model. No filesystem folder is required for board access.

## Data and publication boundary

`model.ts` defines a validated version-1 JSON document, stable IDs, card geometry,
source content and embedded image assets. Export produces a portable document
without local file paths or temporary object URLs. A future publishing service
can serve a validated snapshot to the same `Whiteboard` with `readonly` enabled,
without exposing a repository or write credentials. Publication/authentication is not implemented. Conversation cards hold local session
references; JSON export strips those references and the read-only viewer renders
an inert title placeholder, without mounting an agent or loading private history.

`server/store.ts` owns a durable HyDB database under the Chromium profile's
`Agents/whiteboards` directory. It runs in the browser-owned Node worker and
exposes policy-checked HyApp commands. The existing native private pipe carries
requests; no local HTTP server or new native message handler is required.

`repository.ts` maintains a long-lived in-memory HyDB replica in each frontend.
It uses a HyApp gateway client for commands and local queries. Pending edits are
layered over confirmed rows and reconciled after acknowledgement; failures roll
back the local layer and remain visible. The backend uses a live HyApp query
subscription. The private pipe is request/response, so each frontend polls its
changed-board feed every 500 ms. Unchanged documents are not retransmitted.
There is no full-database rebuild or profile-snapshot write for each edit.
This is a local profile feature, not cross-device or offline synchronization.

### Upgrading existing personal boards

On first launch, the shell takes the legacy writer lock and reads the existing
`hydra-whiteboards` IndexedDB `state/profile` snapshot. The backend validates and
imports all boards plus a SHA-256 receipt in one durable transaction. Existing
IDs, assets, card geometry, titles and tab URLs are preserved. The original
IndexedDB snapshot is retained and never written by the new editor.

Interrupted transfers do not apply partial imports. After a lost acknowledgement
or restart, the receipt prevents reimporting an old snapshot over newer backend
edits. A different legacy snapshot or conflicting backend board fails explicitly;
neither copy is silently overwritten. The UI surfaces migration/storage errors
and supports retry. Large images use 48,000-character chunks to fit the native
512 KiB request limit; transfers have a 128 Mi-character limit and abandoned
transfers expire. The backend must be reachable before edits can be saved.

The importer runs against the profile of the app being launched, including the
normal personal profile at the repository's `.local/profile`. A task/test profile
has its own independent database. Installing this version triggers migration;
opening a task preview alone does not migrate the running personal app.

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
- `npm run test:whiteboard-selection --workspace=@hydra/browser`
- `npm run test:whiteboard-migration --workspace=@hydra/browser`
- `npm run test:whiteboard-conversations --workspace=@hydra/browser`

The interaction test uses isolated headless Hydra and retains PNGs, browser logs,
and results under `.logs/whiteboard-*`. The binary **must include this worktree's
native preview-source and worker shutdown changes**; a prior binary can render the editor but cannot
verify code execution. Set `HYDRA_TEST_BINARY` to that binary's absolute path.

The migration browser test starts with a legacy IndexedDB fixture, verifies exact
content preservation, checks synchronization between windows, and restarts the
browser to prove that backend edits survive without reimport. For an existing
profile, `HYDRA_LEGACY_INDEXEDDB` can point to a consistent, whiteboard-only copy
of its origin directory. The test copies that fixture into a fresh profile; it
never launches against the personal profile.
