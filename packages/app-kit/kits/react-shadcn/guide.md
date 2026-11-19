# Kit react-shadcn: React, shadcn/ui and Tailwind CSS

Apps whose `app.json` has `"kit": "react-shadcn"` use this guide.

## Framework

Build an ordinary React 19 application in TypeScript/TSX with function
components and hooks. The UI is [shadcn/ui](https://ui.shadcn.com): the
component source lives in the app (`components/ui/*.tsx`), built on Radix
primitives from the `radix-ui` package and styled with Tailwind CSS v4.
Edit those files freely; they belong to the app. Start from the supplied
starter rather than replacing its build/runtime setup.

The host supplies the compiler and these packages: `react`, `react-dom`,
`react-router`, plus everything the shadcn/ui library uses: `radix-ui`, `cn`,
`lucide-react`, `class-variance-authority`, `clsx`, `tailwind-merge`,
`tailwindcss`, `tw-animate-css`, `@base-ui/react`, `@shadcn/react`, `cmdk`,
`date-fns`, `embla-carousel-react`, `input-otp`, `react-day-picker`,
`react-hook-form`, `@hookform/resolvers`, `react-resizable-panels`, `recharts`,
`sonner` and `vaul`, as well as HyDB, HyApp, Zod and AppKit. Always use those
host versions. Never install `react`, `react-dom` or `react-router` (validation
rejects them); if the others appear in `package.json` (the shadcn CLI adds
them), validation warns and uses Hydra's copy. Never add another CSS framework.
Do not start a dev server, launch Hydra, or run Hydra repository/browser tests
to build an app. Missing imports and type errors are reported by
`apps_validate`. Apps run in dedicated Hydra cards/tabs, without a localhost
server. Use AppKit's gateway and asset APIs for storage; the renderer has no
cookies or `localStorage`.

Imports:

- `@hydra/app-kit`: `connectApp`, `defineFunctions` (shared with every kit).
- `@hydra/app-kit/react`: `useGatewayQuery`, `useCommandDispatcher`, `useFunctionStream`.
- `@hydra/app-kit/router`: `HydraRouter` (react-router's `MemoryRouter`, saved in the tab or card URL).
- `@/…`: the app's own files, e.g. `@/components/ui/button`, `@/lib/utils`.
- `@hydra/app-kit/ui`, `/css` and `/solid` belong to the solid-paper kit and are not available.

## Files

- `main.tsx`: connects with `connectApp`, renders the React tree with
  `createRoot` and imports `./app.css`.
- `app.css`: the stylesheet. It imports `tailwindcss`, `tw-animate-css` and
  `@hydra/app-kit/shadcn.css` (the theme); add `@theme`, `@utility` or plain CSS
  rules below them. The build compiles it with the Tailwind classes found in the
  app's source files.
- `components/ui/`: the shadcn/ui components the app uses. The starter has
  alert, badge, button, card, checkbox, dialog, dropdown-menu, input, label,
  select, separator, skeleton, switch, tabs, textarea and tooltip. Components
  import `cn` from the `cn` package; `lib/utils.ts` re-exports it for snippets
  that use `@/lib/utils`.
- `components.json`: the shadcn configuration (aliases `@/components`,
  `@/lib/utils`, `@/hooks`), used by the shadcn CLI.

## Adding components

Hydra ships the whole shadcn/ui library (61 components, from the official
registry, matched to the package versions above and working offline). Add
components with `apps_add_components({workspaceId, components: ["sidebar",
"calendar"]})`; omit `components` to list them. It copies each component and
the library files it imports (for example sidebar brings sheet, tooltip and
`hooks/use-mobile`). Files the app already has are kept unless you pass
`overwrite: true`. The copies belong to the app: edit them freely. The library
includes accordion, alert-dialog, avatar, breadcrumb, calendar, carousel,
chart (recharts), combobox, command (cmdk), context-menu, drawer (vaul), empty,
field, form (react-hook-form), hover-card, input-group, input-otp, item, kbd,
menubar, navigation-menu, pagination, popover, progress, radio-group, resizable,
scroll-area, sheet, sidebar, slider, sonner (toasts; follows Hydra's theme),
spinner, table, toggle, toggle-group and more.

For something the bundled library does not have (a newer component or a
third-party registry), the shadcn CLI works in the working copy:
`npm exec --yes -- shadcn@latest add <name> -y` (network access may need
approval). Never pass `--overwrite`; it would replace the app's edited
components. The CLI appends a `@custom-variant dark` rule plus `:root` and
`.dark` blocks of fixed colours to `app.css`; delete them, because Hydra sets the
theme and `@hydra/app-kit/shadcn.css` already defines every shadcn variable
(the build fails until they are gone). Packages it adds that Hydra supplies only
produce a validation warning; other new packages install normally.

## Routing

Give every distinct screen its own route with react-router inside
`HydraRouter`. Hydra saves the current route in the app tab or whiteboard card
URL (`hydra-app://<installation-id>/notes/42`) and reopens that screen later.
Selections, open records, tabs and filters the user would expect to return to
belong in the path or query string; React state does not survive the app being
closed.

```tsx
import {Routes, Route, Link, Outlet, useNavigate, useParams, useSearchParams} from 'react-router';
import {HydraRouter} from '@hydra/app-kit/router';

<HydraRouter>
  <Routes>
    <Route element={<Layout/>}>      {/* renders <Outlet/> */}
      <Route path="/" element={<Notes/>}/>
      <Route path="/notes/:id" element={<Notes/>}/>
      <Route path="/files" element={<Files/>}/>
      <Route path="*" element={<NotFound/>}/>
    </Route>
  </Routes>
</HydraRouter>
```

Use `<Link to>`, `<NavLink>`, `useNavigate()`, `useParams()` and
`useSearchParams()`. Plain `<a href="/files">` links to the app's own paths also
navigate in-app; `http(s)` links open browser tabs. Do not use `BrowserRouter`,
`HashRouter` or `createBrowserRouter`: the app document has no address bar and
those routes would not be saved. Handle routes to deleted records with a clear
fallback. A route is at most 2048 characters.

## Live data, commands and streams

```tsx
const app = await connectApp({commands, reads, functions}); // once, before render
function Notes() {
  const notes = useGatewayQuery(app.client, noteQuery);     // {data, loading, error, refetch}
  if (notes.loading && !notes.data) return <Skeleton className="h-4 w-1/2"/>;
  return notes.data?.map(note => <div key={note.id}>{note.title}</div>);
}
```

- `useGatewayQuery(client, query)` fetches once and then follows changes;
  never poll. Pass a query constant from `model.ts` registered in `reads`, never
  one built during render.
- `useCommandDispatcher(client)` returns `dispatch(name, input)` with
  `isPending(name)` for disabling buttons; `app.client.dispatch` also works.
- `useFunctionStream<Chunk, Result>()` returns `{chunks, result, error,
  running, start, cancel}`; call `start(app.stream(name, input))`. Unmounting
  cancels the stream.
- Share `app` with components through context or a module variable (the starter
  uses a small `AppContext`). Show loading, empty, pending and error states.

## Design

**Theme.** Hydra sets `data-theme="light|dark"` and the workspace hue on the
app's `<html>` and updates them live. `@hydra/app-kit/shadcn.css` derives
shadcn's variables from Hydra's tokens, so use the semantic Tailwind colours and
the app follows Hydra:

- Surfaces: `bg-background` (the app), `bg-card`, `bg-popover`, `bg-muted`,
  `bg-secondary`, `bg-accent` (hover/selection).
- Text: `text-foreground`, `text-muted-foreground`, `text-primary`,
  `text-destructive`; `bg-primary text-primary-foreground` for primary actions.
- Lines: `border` (uses `border-border`), `border-input`, `ring-ring`.
- Charts: `chart-1` … `chart-5`.

Never hard-code colours such as `bg-white`, `text-gray-500` or hex values;
they break in the other theme. `dark:` variants follow Hydra's theme, not the
OS; they are rarely needed because the variables already switch. To restyle,
override a variable in `app.css` (`:root { --radius: 12px; }`), not each class.
For canvas or chart code, read `document.documentElement.dataset.theme`.

**Size.** Apps usually run in a sidebar pane or a whiteboard card 320–800px
wide, only sometimes full screen. The app root (`#root`) is a size container:
use container-query variants (`@sm:`, `@md:`, `@lg:`, `@2xl:` = 42rem) to adapt
to the app's own width, not viewport variants (`sm:`, `md:`) which follow the
window. Start single-column; add side-by-side panes from `@2xl:`. Keep pages
`h-full` with scrolling regions (`min-h-0 overflow-y-auto`) rather than a
scrolling document.

**Layout.** Use `flex`/`grid` with `gap-*` for spacing between siblings and
`p-*` on containers; avoid margins on children. Typical: `p-4` page padding,
`gap-1`–`gap-2` inside control groups, `gap-3`–`gap-4` between blocks. Hydra
already shows the app's name and icon in a title bar, so do not repeat it as a
page heading; start with the app's own navigation or content. Prefer lists and
whitespace over boxing everything in cards.

**Components.** `Button` (`variant`: default, secondary, outline, ghost, link,
destructive; `size`: default, sm, lg, icon, icon-sm, icon-lg; `asChild` to
render a `Link`), `Input`, `Textarea`, `Label`, `Checkbox`, `Switch`, `Select`,
`Tabs`, `Dialog`, `DropdownMenu`, `Tooltip`, `Card`, `Badge`, `Alert`,
`Separator`, `Skeleton` in the starter; add the rest as above. For toasts, add
`sonner`, render `<Toaster/>` once and call `toast()` from `sonner`. Dialogs, menus and tooltips render in portals inside
the app document. Forms work normally: `<form onSubmit>` with
`event.preventDefault()`, submit buttons and Enter.
