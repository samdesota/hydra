# Whiteboards

A Solid editor and read-only renderer, independent of Chromium. `src/editor.tsx`
exports `WhiteboardEditor` (repository-backed) and `Whiteboard` (document-based;
set `readonly` to hide editing and disable mutations while retaining widget
interaction and pan/zoom). Import `src/styles.css` alongside either component.

Boards contain Markdown, raster-image, HTML/CSS/JavaScript agent conversation, browser and web link cards. Hover a card to reveal borderless edit/delete controls in its top margin.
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
Press **Shift-1** to zoom and pan so every card is in view, for example after
scrolling into empty canvas. The same **Center content** action appears in the
canvas right-click menu.
Drag any selected card to move the selection, or press Delete/Backspace to remove it.
Use **Command/Ctrl-C** and **Command/Ctrl-V** to duplicate selected cards or paste
an entire selection into another whiteboard in the same Hydra profile. Copies
keep their relative layout, complete groups, and image/widget attachments, with
new card identities. Web panes reopen their saved URLs; live page state is not
copied. New web panes take native keyboard focus; click the canvas before another
board shortcut. Clipboard file references must still exist on the source board
at paste time; after paste, the destination owns independent file copies.
Selecting an image inside a Markdown card and copying/pasting duplicates its row,
including its size. Text editors and active web pages retain normal text shortcuts.

Conversation clipboard copies fork the provider session and retain the complete transcript and tool history. Codex uses thread/fork, Claude uses forkSession, and open models copy their checkpoint. Copies keep model, folder and account settings but bind to the destination card. Finish or stop an active turn before copying. An unstarted conversation remains unstarted.

Press **Command-G** to group two or more ungrouped cards.
Edit the group's title directly; drag its handle, heading background, or border to move all members.
Clear selection with Escape before moving an individual member. The frame follows members' positions
and sizes. **Command-Shift-G** (or **Ungroup**) removes selected group frames while keeping their cards. The group’s delete button offers to keep or delete its items.
Drop a card fully inside a group to add it; cards from other groups transfer membership. Partial overlap or dropping outside leaves membership unchanged. Individual cards remain movable; moving a whole group does not merge groups.
Right-click a card to **Delete card** or **Remove from group** without moving it. Groups are non-nested and persisted.
Hold Command and move two fingers to pan; spread or pinch them while moving to pan and zoom together on macOS. Other hosts retain Command-scroll and Command-pinch, and the header zoom buttons remain available. Both components follow the same starting finger positions: midpoint movement pans at a fixed sensitivity, and separation changes beyond a 30% dead zone zoom continuously without switching pan speed. Returning inside the dead zone restores the starting zoom. Raw gesture rendering is coalesced to animation frames, preserving the final movement when fingers lift. Lifting while moving coasts the pan to a stop; two fingers or a click catch it, and releasing Command does not. Native momentum is suppressed to avoid duplicate movement.
Escape cancels an active move or resize, including after interacting with a widget.
Drag, paste or right-click to add images inside a Markdown card. Each image takes a
full row. Hover an image and drag the bar at its bottom edge to resize it; smaller
images stay centered, and the size is saved as a percentage of the card width.

Image cards show only the image, with hover controls and an expand button. The expanded
viewer fills the board: drag or scroll to pan, pinch or use +/− to zoom, Fit to reset,
and Escape or × to close. This view does not change the saved card.
Uploaded PNG/JPEG/GIF/WebP files retain their original bytes, up to 20 MiB/file,
40 megapixels/image and 1 GiB/board. Code previews run on Save; attached CSS,
classic JavaScript and JSON files are supported. External network requests,
frames, forms and popups remain blocked.

## Mindmaps

Right-click the canvas and choose **New mindmap**. Edit the central idea, then
press Tab to add a child or Enter to add a sibling (Enter at the root adds a branch).
Hover a node to reveal add-child, add-sibling, and delete-branch buttons.
Click its outer padding to select the node without editing text; Delete or
Backspace removes the selected node and its descendants. Backspace in an empty
text field removes that node. Removing the root deletes the entire mindmap.
Deleting a branch removes its descendants. Escape leaves text editing; Shift-Tab
retains normal keyboard navigation. Drag the map's top margin to move the whole
map, or double-click it to fit the map in view. Canvas zoom handles larger trees.

Colored, curved branches fan out on both sides of a compact central topic.
Open text labels replace node boxes; descendants inherit their main branch’s color.
Layout expands automatically
and keeps the center anchored during UI edits. Labels grow with their text. Trees support up to 200 nodes with labels up to 120 characters.
Mindmaps save, export/import, and render in read-only boards like other cards.
Agents use `kind: "mindmap"` with `content` containing JSON
`{"nodes":[{"id":"root","label":"Central idea","parent":null}]}`.
Exactly one root has a null parent; every other node references a parent ID.
Array order determines branch order. The renderer derives map dimensions from
the tree, so card width/height do not resize it.

## Image imports and widget attachments

Agents use `import_whiteboard_file` with exactly one `{url}` or `{path}` and an
optional display `name`. URL imports accept public HTTP(S) resources without
cookies or credentials, validate and pin resolved addresses on each redirect,
and have a 30-second timeout and five-redirect limit. Local paths must resolve
inside an attached folder or the private writable session workspace supplied in
the agent context. No attached folder is needed for URL imports or session
workspace files. Imports do not require tool approval; other approval policies
are unchanged. URL requests send a browser-compatible User-Agent, but sites
requiring cookies or authentication can still refuse them.
The host copies bytes unchanged and returns `assetId`, `mimeType`, `byteSize`,
SHA-256 and image dimensions. There is no automatic resizing or recompression.

To show an imported image inside a Markdown card, call
`add_whiteboard_markdown_image` with `cardId`, `assetId` and optional `alt`,
`widthPercent` (10-100) and `position` (`start` or `end`). Card content stores a
normal Markdown reference, `![alt](hydra-asset:<assetId>#width=60)`, so agents can
also place one anywhere with `update_whiteboard_card`. Images fill their row unless
a width is set. Remote image URLs do not display; import them first. Files referenced
this way count as in use and are included in exports.

Use `create_whiteboard_card` with `kind: "image"` and `assetId` to place an imported
image. Supply the usual caption (`content`) and geometry; the renderer preserves
aspect ratio within those bounds. `update_whiteboard_card` can replace `assetId`
without changing the caption or position. Legacy inline assets remain supported.
`list_whiteboard_files` returns paginated metadata and referencing card IDs;
`view_whiteboard_file` inspects an imported image before placement.
`open_whiteboard_file` copies any board file (original bytes, original name)
into the agent's session workspace and returns its path, so agents read PDFs and
other files with their own tools and skills. Editing that copy does not change
the board; import an edited file instead.

For widgets, create a code card with a manifest such as:

```json
{"files": [{"path": "assets/meal.jpg", "assetId": "<imported UUID>"}],
 "content": "<img src=\"assets/meal.jpg\" alt=\"Roasted vegetables\">"}
```

Attach CSS, classic `.js` and UTF-8 `.json` files the same way. Relative HTML image
paths, `srcset`, stylesheet links, CSS `url(...)`, script sources and
`fetch("data/meals.json")` resolve only attached files. Paths are relative, unique,
and cannot traverse directories. Use `hydraFiles.url("assets/meal.jpg")` for images
created dynamically by widget JavaScript. Module scripts and CSS `@import` are
not supported; use classic scripts and explicit stylesheet links. Fetch supports
GET/HEAD only and cannot contact the network. Missing files show an error.

Only manifests and metadata are saved in board JSON. File bytes live under
`Agents/whiteboards/files/<board-id>/<sha256>` and are fetched on demand. The
sandbox receives an attachment snapshot after its small bootstrap loads, so
neither image bytes nor large widget content are put in its URL. It constructs
lossless data URLs internally to work with the existing restrictive native CSP;
agents do not author base64 or squeeze images into the HTML character limit.
Widgets without attachments retain the existing preview path.

Replace attachments atomically with `update_whiteboard_card` and `patch.files`.
Imported files remain available after detaching/deleting cards, allowing reuse.
`remove_whiteboard_file` removes an unused asset, refusing if any card references
it; shared bytes remain until the last asset ID is removed. Startup removes
orphaned files from interrupted imports. Board deletion is not currently exposed.

Export includes file bytes and strips conversation session references. The
repository's `importBoard` restores portable JSON into a new board, verifies
hashes and types, and never overwrites an existing board. Standalone readers can
render exported files directly or provide `resolveFile(assetId)` when using a
metadata-only document. Legacy JSON and migration receipts remain unchanged.

## PDFs

PDFs are board files like images: drop one on the canvas, choose **Image or PDF
card** from the board menu, or have an agent call `import_whiteboard_file`. The
host recognizes PDFs by their `%PDF-` header. PDFs may be up to 512 MiB (other
files stay at 20 MiB) within the 1 GiB/board limit; without Hydra's native file
channel (below), dropped PDFs keep the 20 MiB limit. Imported PDFs stay attached to the board (listed by
`list_whiteboard_files` and included in exports) whether or not a card shows them.

A `pdf` card references the file with `assetId` and stores its reading position
as card content: `{"page": 12, "offset": 0.4, "zoom": 1.5}`, the topmost visible
page, the fraction of that page scrolled past the card's top edge, and the
reader's zoom relative to fitting the page width (25–500%; omitted at 100%).
Empty content opens at page 1.

The card's toolbar has a page field (type a number and press Enter), zoom out,
the zoom level (click to fit the width) and zoom in, and Find. Pinch on a
trackpad (ctrl+wheel) zooms around the pointer; ⌘+, ⌘− and ⌘0 also work while
the reader has focus. Pages stretch while zooming and re-render sharply once it
settles. ⌘F opens Find; results start from the current page, highlight on the
page, and Enter/⇧Enter or ⌘G/⇧⌘G step through them. Matching ignores case and
treats any whitespace (including line breaks) as a space. Escape closes Find.
Keys pressed inside the reader frame are forwarded to the toolbar, which lives
in the shell. The position is saved shortly after scrolling stops, restored once when
the card mounts, and re-anchored when the card is resized or made fullscreen.
Agents create one with `create_whiteboard_card` and `kind: "pdf"`, and read a
PDF's contents by opening it with `open_whiteboard_file`.

The reader runs in an isolated, opaque-origin frame (its own renderer process).
pdf.js parses in a worker inside that frame, and pages render on demand near the
visible area with a selectable text layer, so large or complex PDFs never block
the shell. The frame loads only the byte ranges pdf.js asks for. How much a
document needs to open depends on its structure: files with a balanced page tree
or linearization load a small fraction; a flat page tree with page objects
spread through the file makes pdf.js read most of it.

**Native file channel.** Hydra's browser process moves file bytes without base64,
JSON or the agent worker (`overlay/.../hydra/dev_resources.cc` and
`workspace_handler.cc`):

- *Reads.* The shell asks for a capability URL for one stored file
  (`hydraBoardFileUrl`). `chrome-untrusted://hydra-files/<token>?offset=&length=`
  reads that slice (at most 4 MiB) straight from the content-addressed store.
  Each open reader gets its own URL, which works only in the profile that issued
  it and is revoked when the card closes, its frame reloads, or the shell
  reloads, closes or crashes. There is no timed expiry, because pdf.js keeps
  requesting ranges for as long as the card is open.
  WebUI data sources see only the URL, so ranges travel in the query. Only
  sandboxed (`null`-origin) frames may read the response. The reader
  frame uses the dedicated `chrome-untrusted://hydra-pdf` host, whose only
  allowed connection is `hydra-files`, and fetches 1 MiB pieces itself.
- *Uploads.* Dropped and chosen files are sent as 4 MiB `ArrayBuffer` pieces
  (`hydraStageFile`) and appended to `<profile>/Agents/whiteboards/staging/<id>`.
  The `uploadStaged` board request then verifies the size and type and moves the
  file into the store. Abandoned staged files are removed after a day.
- *Agents.* `open_whiteboard_file` copies stored files on disk.

Older native builds lack the channel (`hydraBoardFiles` load-time flag); the
reader then uses the `hydra-app` host and asks the card for ranges (`fileRange`
board requests, base64, 1 MiB each, four at a time across cards), and uploads
stay base64. The headless smoke test covers both paths: on a native build it
uploads a 32 MiB PDF and reads a 16 MiB flat-tree PDF with shell frame gaps
under 250 ms.
Replacing a PDF card's `assetId` remounts the reader and resets the position to
page 1 unless the change supplies one. The shell build (`packages/browser/tools/ui.mjs`) bundles
`src/pdf-frame.ts` with pdf.js and a classic-script pdf.js worker as the
`hydra:pdf-runtime` text module. Password-protected PDFs, annotations and forms
are not supported.

## Browsers

Click a web link in a whiteboard to choose **Open in new tab** or **Place on whiteboard**. In a mounted web pane, links that stay in the same tab navigate the pane directly; links that would open a new tab or window show the menu with an extra **Open inline** option that loads them in that pane. Placement switches to a crosshair: a default-size preview follows the pointer. Click to place it, drag to resize it from its center, or press Escape to cancel. Markdown, conversations, sandboxed HTML previews, and mounted web panes share this menu.

In Hydra, right-click empty canvas and choose **New Web Pane**, then click to
place the previewed default size or drag to resize it from its center. **New conversation** works the same way. Use the compact address field and back/forward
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

## Web links

A web link card shows a page as a compact link instead of a live site: a thumbnail,
the page title, a brief AI-generated description and the host. Clicking the title
shows the usual link menu. Add one by pasting a single HTTP(S) URL onto the canvas,
or right-click empty canvas and choose **Web link…**. Right-click a browser pane's
frame or address bar and choose **Convert to web link**; right-click a web link and
choose **Open as web pane** to go back. Both keep the URL, position and group.

Content is JSON `{url, title?, description?}`; the thumbnail is the card's image
asset. In Hydra, the agent worker (`packages/agents/server/link-preview.mjs`)
reads converted panes over its private DevTools socket and fetches other URLs. It
uses the page's Open Graph image, or a screenshot when there is none: the live
pane's, or a short-lived hidden tab's for pasted URLs. The description comes from
the small model chosen in Settings → Models (the spelling model); without one, the
page's meta description is kept. Previews are saved with the board, so read-only
viewers show them without network access.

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
conversation cards expose titles; agents can read another conversation's
transcript on the same board (user messages and final answers, no tool activity)
with `read_whiteboard_conversation`, and the visible text of a loaded browser card's page
with `read_whiteboard_browser_page`. To see or operate that page, an agent controls it
with the browser toolset, using the card ID as the tab ID. Images require
a vision-capable model. No filesystem folder is required for board access.

## Data and publication boundary

`model.ts` defines a validated version-1 JSON document, stable IDs, card geometry,
source content, widget file manifests, legacy embedded images and stored-file metadata. Export resolves all file bytes into a portable JSON document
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
back the local layer and remain visible. Storage is normalized into `whiteboards`
(metadata and ordered child IDs), `whiteboardPlacements` (one typed JSON payload
per card), `whiteboardGroups`, and `whiteboardAssets`. Every content row has a
required `whiteboardId`; child primary keys are `(whiteboardId, id)`, so imported
IDs can be reused across boards. The profile-wide `whiteboardImports` receipt is
migration bookkeeping, not editable board content. Files remain outside the DB.

Common card patches and moves use direct primary-key reads and only write the
affected placements. Relationship changes validate a transaction-local board and
persist its row diff atomically. Ordered ID lists on the metadata row preserve
paint order and allow transactional child reads: HyDB transactions currently
expose `get`, but no query/scan method.

A backend cache starts from one storage snapshot and follows HyDB's commit
stream. It applies every commit atomically. Agent reads wait for the durable
head; full boards are assembled only after a change, and single-card reads fetch
only that card and the conversation binding. Sidebar summaries and native-browser
ownership checks avoid cloning board contents.

The private pipe remains request/response, so frontends poll every 500 ms with a
constant-size cursor. Responses contain only changed rows and deletion keys;
there is no whole-board hashing or retransmission on a card edit. A bounded
256-commit key journal falls back to a full snapshot for old cursors or worker
restarts. Initial frontend replication still includes all boards so the shell
can track embedded browser ownership across hidden boards. This is local profile
synchronization, not cross-device or offline synchronization.

Boards are stored in HyDB's LMDB engine (`lmdb/` in the store directory). A
legacy `hydb.data` there is migrated on first open and kept for rollback until
it is removed by hand. Commit history keeps before/after rows, including deleted
rows' `whiteboardId`, for the last 500 commits; older history is collected every
ten minutes. Future board-history filtering can match that column on either
side of each change. Undo/redo and a history query API are not implemented.

### Upgrading existing personal boards

Existing backend document rows are upgraded by the ordered migration in
`server/migrations.ts`. Nullable metadata columns and child tables are created,
then all documents are validated and converted in one data step. Required-column
constraints and removal of the old document column follow only after that step
commits. HyDB records each step durably and resumes interrupted migrations;
IDs, array order, optional fields, file references, and import receipts survive.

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
512 KiB request limit; transfers have a 160 Mi-character limit and abandoned
transfers expire. The backend must be reachable before edits can be saved.

The importer runs against the profile of the app being launched, including the
normal personal profile at the repository's `.local/profile`. A task/test profile
has its own independent database. Installing this version triggers migration;
opening a task preview alone does not migrate the running personal app.

## Code isolation

The package accepts `previewSource(code)` as a host adapter. Standalone web hosts
can use the default sandboxed data URL if their CSP permits it. Hydra instead
uses `chrome-untrusted://hydra-whiteboard-preview/`, served by its native adapter
with a restricted response CSP and sandbox. It has no Mojo bindings. The iframe does not receive `allow-same-origin` or a privileged parent API.
The parent sends only the current widget’s attached files in a one-time message;
existing link and Command-key messages remain narrowly scoped to their frame. Markdown is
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
- `node packages/browser/tools/whiteboard-files-smoke.mjs` (from repository root)
- `npm run test:whiteboard-pdf --workspace=@hydra/browser`
- `npm run test:whiteboard-file-urls --workspace=@hydra/browser` (file URL revocation
  and profile isolation; needs a native build with `hydraReleaseBoardFiles`)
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
