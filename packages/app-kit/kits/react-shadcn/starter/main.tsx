import {createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {Link, NavLink, Outlet, Route, Routes, useLocation, useNavigate, useParams} from 'react-router';
import {FileIcon, FolderIcon, NotebookPenIcon, PlusIcon, Trash2Icon} from 'lucide-react';
import {connectApp, type AppAsset} from '@hydra/app-kit';
import {HydraRouter} from '@hydra/app-kit/router';
import {useGatewayQuery} from '@hydra/app-kit/react';
// shadcn/ui components live in this app (components/ui) and can be edited.
// Their colours follow Hydra's light/dark theme and workspace hue (app.css).
import {Alert, AlertDescription, AlertTitle} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {Card, CardAction, CardContent, CardHeader, CardTitle} from '@/components/ui/card';
import {Input} from '@/components/ui/input';
import {Skeleton} from '@/components/ui/skeleton';
import {Textarea} from '@/components/ui/textarea';
import {cn} from '@/lib/utils';
import {commands, reads, noteQuery, functions} from './model.ts';
import './app.css';

const connect = () => connectApp({commands, reads, functions});
type App = Awaited<ReturnType<typeof connect>>;
const AppContext = createContext<App | null>(null);
function useApp() {
  const app = useContext(AppContext);
  if (!app) throw new Error('useApp must be used inside <AppContext>');
  return app;
}

// Errors and the busy flag shared by the screens. `run` reports failures in the
// banner above the current screen instead of throwing.
const StatusContext = createContext<{busy: boolean; run(action: () => Promise<unknown>): Promise<boolean>; error: string}>({busy: false, run: async () => false, error: ''});
function StatusProvider({children}: {children: ReactNode}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => () => {mounted.current = false;}, []);
  const run = useCallback(async (action: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try {await action(); return true;}
    catch (cause) {if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause)); return false;}
    finally {if (mounted.current) setBusy(false);}
  }, []);
  return <StatusContext.Provider value={{busy, run, error}}>{children}</StatusContext.Provider>;
}

// Hydra shows the app's name and icon in a title bar above the app, so the app
// starts with its own navigation instead of repeating the name.
function Shell() {
  const {error} = useContext(StatusContext);
  const {pathname} = useLocation();
  const tab = ({isActive}: {isActive: boolean}) => cn('inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground', isActive && 'bg-secondary text-foreground');
  return <div className="flex h-full flex-col">
    <nav aria-label="Sections" className="flex gap-1 px-4 pt-3">
      <NavLink to="/" className={({isActive}) => tab({isActive: isActive || pathname.startsWith('/notes/') || pathname === '/new'})} end><NotebookPenIcon className="size-4"/>Notes</NavLink>
      <NavLink to="/files" className={tab}><FolderIcon className="size-4"/>Files</NavLink>
    </nav>
    {error && <div className="px-4 pt-3"><Alert variant="destructive"><AlertTitle>Something went wrong</AlertTitle><AlertDescription>{error}</AlertDescription></Alert></div>}
    <main className="min-h-0 flex-1">
      <Outlet/>
    </main>
  </div>;
}

// `/` lists notes, `/new` and `/notes/:id` open the editor. In a wide card the
// list and editor sit side by side; in a narrow one the editor replaces the list.
function Notes() {
  const app = useApp();
  const notes = useGatewayQuery(app.client, noteQuery);
  const {id} = useParams<{id?: string}>();
  const location = useLocation();
  const editing = location.pathname !== '/';
  const [stats, setStats] = useState<{notes: number; words: number}>();
  // Recount on the server whenever the live note list changes.
  useEffect(() => {
    let current = true;
    if (notes.data) void app.call('noteStats', {}).then(value => {if (current) setStats(value);}, () => {});
    return () => {current = false;};
  }, [app, notes.data]);
  const preview = (text: string) => text.split('\n').find(line => line.trim())?.trim() || 'No additional text';
  const list = <div className="flex flex-col gap-1 p-4">
    <Button asChild variant={location.pathname === '/new' ? 'secondary' : 'ghost'} className="justify-start">
      <Link to="/new"><PlusIcon/>New note</Link>
    </Button>
    {notes.loading && !notes.data ? <div className="flex flex-col gap-2 px-3 py-2"><Skeleton className="h-4 w-2/3"/><Skeleton className="h-4 w-1/2"/></div>
      : notes.data?.length ? <nav aria-label="Notes" className="flex flex-col gap-0.5">
        {notes.data.map(note => <Link key={note.id} to={`/notes/${note.id}`} className={cn('rounded-md px-3 py-2 transition-colors hover:bg-accent', note.id === id && 'bg-secondary')}>
          <div className="truncate text-sm font-medium">{note.title}</div>
          <div className="truncate text-xs text-muted-foreground">{preview(note.body)}</div>
        </Link>)}
      </nav>
      : <p className="px-3 py-6 text-center text-sm text-muted-foreground">No notes yet. Your first idea starts here.</p>}
    {stats && <p id="note-stats" className="px-3 pt-2 text-xs text-muted-foreground">{stats.words} {stats.words === 1 ? 'word' : 'words'} across {stats.notes} {stats.notes === 1 ? 'note' : 'notes'}</p>}
  </div>;
  return <div className="grid h-full @2xl:grid-cols-[18rem_1fr]">
    <div className={cn('min-h-0 overflow-y-auto', editing && 'hidden @2xl:block')}>{list}</div>
    <div className={cn('min-h-0 overflow-y-auto', !editing && 'hidden @2xl:block')}>
      <Editor key={(location.state as {draft?: string} | null)?.draft ?? id ?? 'new'} id={id} note={notes.data?.find(note => note.id === id)} loading={notes.loading}/>
    </div>
  </div>;
}

// Keyed by the route's id, so each note starts from its saved text; later live
// updates do not overwrite an edit in progress. Saving a new note moves to its
// route but keeps the same editor (the `draft` key) and what was typed.
function Editor({id, note, loading}: {id?: string; note?: {title: string; body: string}; loading: boolean}) {
  const app = useApp(), navigate = useNavigate(), location = useLocation();
  const {busy, run} = useContext(StatusContext);
  const [title, setTitle] = useState(note?.title ?? ''), [body, setBody] = useState(note?.body ?? '');
  const created = Boolean((location.state as {draft?: string} | null)?.draft);
  const [status, setStatus] = useState('');
  const loaded = useRef(Boolean(note));
  useEffect(() => {
    if (loaded.current || !note) return;
    loaded.current = true; setTitle(note.title); setBody(note.body);
  }, [note]);
  // A note saved a moment ago may not have reached the live list yet.
  if (id && !loading && !note && (!created || loaded.current)) return <div className="flex flex-col items-center gap-3 p-8 text-center">
    <p className="font-medium">Note not found</p>
    <p className="text-sm text-muted-foreground">It may have been deleted.</p>
    <Button size="sm" onClick={() => navigate('/new')}>Write a new note</Button>
  </div>;
  async function save(event: FormEvent) {
    event.preventDefault();
    const noteId = id || crypto.randomUUID();
    if (await run(() => app.client.dispatch('saveNote', {id: noteId, title, body}))) {
      setStatus('Saved');
      if (!id) navigate(`/notes/${noteId}`, {replace: true, state: {draft: 'new'}});
    }
  }
  return <form onSubmit={save} className="mx-auto flex max-w-2xl flex-col gap-3 p-4">
    <div className="flex items-center gap-2">
      <Button type="button" variant="ghost" size="sm" className="@2xl:hidden" onClick={() => navigate('/')}>← Notes</Button>
      <span role="status" className="text-sm text-muted-foreground">{status || (id ? '' : 'New note')}</span>
      <div className="flex-1"/>
      {id && <Button type="button" variant="ghost" size="icon-sm" aria-label="Delete note" disabled={busy}
        onClick={() => void run(async () => {await app.client.dispatch('deleteNote', {id}); navigate('/');})}><Trash2Icon/></Button>}
      <Button type="submit" size="sm" disabled={busy || !title.trim()}>Save</Button>
    </div>
    <Input name="title" aria-label="Title" placeholder="Untitled" required maxLength={120} autoComplete="off" value={title}
      className="h-auto border-none px-0 text-2xl font-semibold shadow-none focus-visible:ring-0 md:text-2xl dark:bg-transparent"
      onChange={event => {setTitle(event.target.value); setStatus('Unsaved changes');}}/>
    <Textarea name="body" aria-label="Note" placeholder="Start writing…" maxLength={20000} value={body}
      className="min-h-[40vh] resize-none border-none px-0 text-base leading-relaxed shadow-none focus-visible:ring-0 md:text-base dark:bg-transparent"
      onChange={event => {setBody(event.target.value); setStatus('Unsaved changes');}}/>
  </form>;
}

function Files() {
  const app = useApp();
  const {busy, run} = useContext(StatusContext);
  const [assets, setAssets] = useState<AppAsset[]>([]);
  const [preview, setPreview] = useState('');
  const refresh = useCallback(() => app.assets.list().then(setAssets), [app]);
  useEffect(() => {void run(refresh);}, [run, refresh]);
  return <div className="flex flex-col gap-4 p-4">
    <div className="flex items-center gap-2">
      <span className="text-sm text-muted-foreground">{assets.length} {assets.length === 1 ? 'file' : 'files'}</span>
      <div className="flex-1"/>
      <Button asChild variant="outline" size="sm" className="relative overflow-hidden">
        <label><PlusIcon/>Add file<input type="file" aria-label="Add a file" disabled={busy} className="absolute inset-0 cursor-pointer opacity-0" onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
          if (file) void run(async () => {await app.assets.upload(file, file.name); await refresh();});
        }}/></label>
      </Button>
    </div>
    {assets.length ? <ul aria-label="Files" className="flex flex-col gap-0.5">
      {assets.map(asset => <li key={asset.id} className="flex items-center gap-3 rounded-md px-3 py-2 hover:bg-accent">
        <FileIcon className="size-4 text-muted-foreground"/>
        <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{asset.name}</div><div className="text-xs text-muted-foreground">{Math.max(1, Math.ceil(asset.byteSize / 1024))} KB</div></div>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run(async () => {
          const blob = await app.assets.read(asset.id);
          setPreview(blob.type.startsWith('text/') || blob.type === 'application/json' ? (await blob.text()).slice(0, 20000) : `${asset.name}: ${blob.size} bytes · ${blob.type}`);
        })}>Open</Button>
        <Button variant="ghost" size="icon-sm" aria-label={`Remove ${asset.name}`} disabled={busy} onClick={() => void run(async () => {await app.assets.remove(asset.id); await refresh();})}><Trash2Icon/></Button>
      </li>)}
    </ul> : <p className="py-6 text-center text-sm text-muted-foreground">No files yet. Keep references and inspiration next to your notes.</p>}
    {preview && <Card>
      <CardHeader><CardTitle>Preview</CardTitle><CardAction><Button variant="ghost" size="sm" onClick={() => setPreview('')}>Close</Button></CardAction></CardHeader>
      <CardContent><pre className="m-0 font-mono text-sm leading-relaxed break-words whitespace-pre-wrap">{preview}</pre></CardContent>
    </Card>}
  </div>;
}

function NotFound() {
  return <div className="flex flex-col items-center gap-3 p-8 text-center">
    <p className="font-medium">Page not found</p>
    <Button asChild variant="outline" size="sm"><Link to="/">Back to notes</Link></Button>
  </div>;
}

// Routes: `/` notes, `/new` new note, `/notes/:id` edit a note, `/files` workspace files.
// HydraRouter keeps the current route in the tab or card URL, so reopening the
// app returns to the same screen. Every distinct screen should have a route.
async function start() {
  const app = await connect();
  createRoot(document.getElementById('root')!).render(<AppContext.Provider value={app}>
    <StatusProvider>
      <HydraRouter>
        <Routes>
          <Route element={<Shell/>}>
            <Route path="/" element={<Notes/>}/>
            <Route path="/new" element={<Notes/>}/>
            <Route path="/notes/:id" element={<Notes/>}/>
            <Route path="/files" element={<Files/>}/>
            <Route path="*" element={<NotFound/>}/>
          </Route>
        </Routes>
      </HydraRouter>
    </StatusProvider>
  </AppContext.Provider>);
}
void start().catch(error => {const root = document.getElementById('root')!; root.textContent = `Unable to open this app: ${error.message}`; root.setAttribute('role', 'alert');});
