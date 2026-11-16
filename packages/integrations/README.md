# Bundled Hydra integrations

Account connectors and local features share `src/registry.ts`: a versioned
manifest, duplicate-checked registry, and turn-scoped tool contexts. Google
Workspace uses the same manifest contract; its existing account grants, OAuth,
vault, lazy discovery, and authorization checks remain in the connector.

To add a bundled integration:

1. Define a manifest with `defineIntegration`. Register the tab matcher and
   optional launcher/card schema in `src/bundled.ts`. A launcher provider can
   search extension-owned data asynchronously and return titled URLs with an
   optional thumbnail or host icon; results
   are namespaced to the integration and one failed provider does not block the
   others. Match only your own URLs.
2. Supply tab and/or card components through `browser/ui/integrations.tsx`.
   The controller treats registered routes as internal tabs; native websites
   keep their existing lifecycle. Card renderers receive content, readonly mode,
   a save callback, and the whiteboard's `Frame` component, not the whiteboard
   repository. Compose card-specific leading controls, title, actions, and body
   through `Frame`; it supplies the standard fullscreen/delete actions and owns
   chrome visibility, focus, dragging, sizing, and iframe pointer transitions.
3. Persist cards as `kind: integration`, with JSON content containing
   `{integrationId, version, data}`. Validate known versions before persistence.
   Unknown integrations/versions are retained and show an unavailable placeholder.
   Introduce explicit payload migrations when changing a card version.
4. For agent capabilities, supply `{manifest, context(sessionId, signal, runtime)}` in
   `createService`'s local integrations argument. A context returns `{tools, call}`.
   These compose with account connector tools through the existing provider/MCP
   path. Tool names must be unique. Contexts must enforce their own resource scope
   and cancellation; `runtime.folders` contains the session's authorized local
   roots. Credentials stay inside account connectors. EPUB contributes an
   `import_epub` tool that validates a file inside those roots, stages it in the
   profile, and lets the Library consume it through the browser-owned agent pipe.
   It also contributes `list_highlights`, which reads a mirror of the reader's
   highlights and notes (optionally filtered by book or text).

Registration is trusted, bundled code. Installable features are modules instead
(app-kit apps with launcher and whiteboard contributions, installed from a
registry folder; see [modules](../../modules/README.md)). Untrusted document content must remain in the sandboxed
preview; registering a component does not grant document scripts shell access.

EPUB stores original files and main reading progress in the profile's
`hydra-books` IndexedDB database. A whiteboard stores only the book hash and its
own location. Files can be selected, dropped anywhere on the Library, or staged
by an agent from an authorized workspace; every path uses the same archive and
metadata validation before IndexedDB persistence. Chapters reflow into single pages sized to the reader or card,
with a chapter-local page indicator. Arrow keys, Page Up/Down, toolbar buttons,
wheel gestures, and horizontal touch swipes turn whole pages. Controls sit in a reserved page margin, appear for 2.5 seconds on opening,
and remain visible while the pointer is anywhere in the top margin or while
using keyboard focus. The reader and sandboxed book pages inherit the workspace
hue and Hydra's light or dark browser theme, updating immediately when either changes. Fading controls
never changes the reading layout. Element/text positions survive reflow;
resizing does not overwrite the saved reading location.
TOC and in-book link jumps enter a temporary exploration mode: the saved reading
position stays at the departure point until the reader chooses Continue reading
here. Return to last location restores that point; closing the reader or restarting
also resumes from it. Ordinary page turns continue saving progress, and whiteboard
passages always keep their own independent location. Board exports preserve that reference; importing the same EPUB in
a different profile resolves it. Books are not bundled into whiteboard exports.
The current reader supports reflowable EPUB 2/3, raster/SVG illustrations, chapter
navigation, and stable chapter/element locations. It uses reader typography;
publisher styles, embedded fonts, fixed layout, media overlays, and encrypted
resources are not supported. Archives and extracted entries are size bounded.

Selecting text in a reader tab creates a highlight. Drags snap to whole words.
A popover below it offers five colors, a note field, and × to clear it; clicking
a highlight reopens it. Highlights live in the `highlights` store of
`hydra-books`, keyed by block ordinal and character offset within the chapter, and
are drawn with the CSS Custom Highlight API so the chapter DOM and its positions
never change. The reader's Highlights pane and the Library's Highlights section list them grouped by date (newest day first, in the
order made) or by chapter/book (reading order); notes are editable in place, and
selecting an entry jumps there in exploration mode. The Library's Books/Highlights
sections are part of the tab URL (`hydra-books://library` and
`hydra-books://library/highlights`); switching rewrites the internal tab's saved
route in place, so a restart reopens the same section. Whiteboard passages do not
create or show highlights. Because the agent worker cannot read IndexedDB, the
browser mirrors a read-only copy to `epubs/highlights.json` in the agent profile
after each change, chunked under the pipe's request size limit.
