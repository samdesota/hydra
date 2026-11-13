import {createSignal, For, Show, type JSX} from 'solid-js';
import {
  ActionBar, AppShell, Spacer, Avatar, Badge, Banner, Box, Button, Card, CardGrid, Checkbox, Content, Dialog, Divider, EmptyState, Field, FieldRow, FormSheet, Icon,
  IconButton, Input, ListGroup, ListRow, NavBar, NavItem, Row, Section, Segmented, Select, SplitView, Stack, Switch, Table, Textarea, Tile, Toast, Toolbar,
  type TableColumn,
} from '../ui/index.ts';
import {css} from '@hydra/app-kit/css';

// Each demo is a self-contained app screen. The gallery renders one instance
// per frame, so every frame keeps its own state.

const swatches = ['canvas', 'pane', 'surface', 'surface-raised', 'surface-muted', 'surface-hover', 'border', 'border-strong',
  'text', 'text-secondary', 'text-muted', 'accent', 'accent-soft', 'accent-text', 'success', 'success-soft', 'warning', 'warning-soft', 'danger', 'danger-soft'];

export function Foundations() {
  return <AppShell>
    <Content><Stack gap={6}>
      <Section title="Colour">
        <div class="g-swatches"><For each={swatches}>{name => <div class="g-swatch"><span style={{background: `var(--ds-${name})`}}/><code>{name}</code></div>}</For></div>
      </Section>
      <Section title="Type">
        <Stack gap={2}>
          <p class="ds-title">Title · 20/24px semibold</p>
          <p class="ds-heading">Heading · 15px semibold</p>
          <p>Body · 13px regular for most interface text</p>
          <p class="ds-prose">Prose · 14px with a looser line height for documents and long notes.</p>
          <p class="ds-muted">Muted · 12px for metadata and hints</p>
          <code style={{font: '12px var(--ds-mono)'}}>Mono · 12px for code and IDs</code>
        </Stack>
      </Section>
      <Section title="Radius and spacing">
        <Row gap={3}><For each={['sm', 'md', 'lg', 'xl']}>{radius => <div class="g-radius" style={{'border-radius': `var(--ds-radius-${radius})`}}>{radius}</div>}</For></Row>
        <Row gap={2}><For each={[1, 2, 3, 4, 5, 6, 8, 12]}>{step => <div class="g-space" style={{width: `var(--ds-space-${step})`}} title={`space-${step}`}/>}</For></Row>
      </Section>
    </Stack></Content>
  </AppShell>;
}

export function Components() {
  const [checked, setChecked] = createSignal(true);
  const [on, setOn] = createSignal(true);
  const [view, setView] = createSignal('list');
  const [nav, setNav] = createSignal('inbox');
  const [dialog, setDialog] = createSignal(false);
  const [toast, setToast] = createSignal('');
  const [name, setName] = createSignal('');
  return <AppShell>
    <Content><Stack gap={6}>
      <Section title="Buttons">
        <Row><Button variant="primary">Save</Button><Button>Cancel</Button><Button variant="ghost">Skip</Button><Button variant="danger">Delete</Button></Row>
        <Row><Button variant="primary" size="sm"><Icon name="plus" size={14}/>New</Button><Button size="sm" loading>Syncing</Button><Button size="sm" disabled>Disabled</Button>
          <IconButton size="sm" icon="edit" label="Edit"/><IconButton size="sm" variant="ghost" icon="trash" label="Delete"/></Row>
      </Section>
      <Section title="Badges and avatars">
        <Row><Badge>Draft</Badge><Badge tone="accent">New</Badge><Badge tone="success" dot>Synced</Badge><Badge tone="warning">Due soon</Badge><Badge tone="danger">Overdue</Badge></Row>
        <Row><Avatar name="Ada Lovelace"/><Avatar name="Grace Hopper" tone="peach"/><Avatar name="Alan Kay" tone="lilac"/><Avatar name="Ken Thompson" size="sm"/></Row>
      </Section>
      <Section title="Inputs">
        <Field label="Name" hint="Shown on shared cards">{field => <Input {...field} value={name()} onInput={event => setName(event.currentTarget.value)} placeholder="Untitled"/>}</Field>
        <Field label="Email" error="Enter a valid email address">{field => <Input {...field} value="ada@" type="email"/>}</Field>
        <Input leadingIcon="search" placeholder="Search notes" aria-label="Search notes"/>
        <Input variant="minimal" leadingIcon="search" placeholder="Minimal: search above a table" aria-label="Minimal search"/>
        <Select variant="minimal" aria-label="Minimal filter"><option>Minimal: filter above a table</option><option>Open</option></Select>
        <Field label="Priority">{field => <Select {...field}><option>Normal</option><option>High</option><option>Low</option></Select>}</Field>
        <Field label="Notes">{field => <Textarea {...field} placeholder="Anything else?"/>}</Field>
      </Section>
      <Section title="Choices">
        <Checkbox checked={checked()} onChange={setChecked}>Include archived</Checkbox>
        <Switch checked={on()} onChange={setOn} label="Sync to whiteboard" description="Mirror changes to cards on the board."/>
        <Segmented label="View" value={view()} onChange={setView} options={[{value: 'list', label: 'List'}, {value: 'grid', label: 'Grid'}, {value: 'calendar', label: 'Calendar'}]}/>
        <Segmented label="Layout" iconsOnly value={view()} onChange={setView} options={[{value: 'list', label: 'List', icon: 'menu'}, {value: 'grid', label: 'Grid', icon: 'grid'}, {value: 'calendar', label: 'Calendar', icon: 'calendar'}]}/>
      </Section>
      <Section title="Navigation">
        <div><NavItem icon="inbox" active={nav() === 'inbox'} count={12} onClick={() => setNav('inbox')}>Inbox</NavItem>
          <NavItem icon="star" active={nav() === 'starred'} count={3} onClick={() => setNav('starred')}>Starred</NavItem>
          <NavItem icon="trash" active={nav() === 'trash'} onClick={() => setNav('trash')}>Trash</NavItem></div>
      </Section>
      <Section title="Feedback">
        <Banner title="Saved">Your changes are stored on this device.</Banner>
        <Banner tone="success" title="Imported 24 notes"/>
        <Banner tone="warning" title="Offline">Edits sync when you reconnect.</Banner>
        <Banner tone="danger" title="Couldn’t save" actions={<Button size="sm" variant="ghost">Retry</Button>}>The note is larger than 20 MiB.</Banner>
        <Row><Button onClick={() => setDialog(true)}>Open dialog</Button><Button onClick={() => setToast('Note archived')}>Show toast</Button></Row>
      </Section>
      <Section title="Surfaces">
        <Card><div style={{padding: 'var(--ds-space-3) var(--ds-inset, 16px)'}}><p class="ds-heading">Card</p><p class="ds-muted">A plain raised surface.</p></div></Card>
        <Card><EmptyState icon="note" title="No notes yet" description="Notes you create here appear on the whiteboard."><Button variant="primary" size="sm">New note</Button></EmptyState></Card>
        <Divider/>
      </Section>
    </Stack></Content>
    <Dialog open={dialog()} onClose={() => setDialog(false)} title="Delete note?" description="This removes the note and its cards from every whiteboard.">
      <Row justify="end"><Button onClick={() => setDialog(false)}>Cancel</Button><Button variant="danger" onClick={() => setDialog(false)}>Delete</Button></Row>
    </Dialog>
    <Toast message={toast()} onDismiss={() => setToast('')}/>
  </AppShell>;
}

const notes = [
  {id: 1, title: 'Weekly planning', excerpt: 'Ship the design sandbox, then review layouts with the team.', date: 'Today', tag: 'Work'},
  {id: 2, title: 'Reading list', excerpt: 'Designing Data-Intensive Applications; The Timeless Way of Building.', date: 'Yesterday', tag: 'Personal'},
  {id: 3, title: 'Whiteboard ideas', excerpt: 'Cards that resize with content, snapping guides, image drops.', date: 'Mon', tag: 'Ideas'},
  {id: 4, title: 'Trip to Lisbon', excerpt: 'Flights booked. Need a place near Alfama for four nights.', date: 'Oct 28', tag: 'Travel'},
  {id: 5, title: 'Recipe: miso soup', excerpt: 'Dashi, white miso, tofu, wakame, scallions.', date: 'Oct 20', tag: 'Personal'},
];

export function NotesSplit() {
  const [selected, setSelected] = createSignal<number | undefined>(1);
  const [detail, setDetail] = createSignal(false);
  const note = () => notes.find(item => item.id === selected());
  return <AppShell>
    <SplitView showDetail={detail()} onBack={() => setDetail(false)} backLabel="Notes"
      list={<>
        <ActionBar><Input variant="minimal" leadingIcon="search" placeholder="Search notes" aria-label="Search notes"/><IconButton variant="ghost" icon="plus" label="New note"/></ActionBar>
        <Content><ListGroup label="Notes"><For each={notes}>{item =>
          <ListRow title={item.title} subtitle={item.excerpt} meta={item.date} selected={selected() === item.id} onClick={() => {setSelected(item.id); setDetail(true);}}/>}</For></ListGroup></Content>
      </>}
      detail={<Show when={note()} fallback={<EmptyState icon="note" title="No note selected" description="Choose a note from the list."/>}>{current =>
        <Content width="readable"><Stack gap={4}>
          <Row justify="between"><Badge tone="accent">{current().tag}</Badge><Row gap={1}><IconButton variant="ghost" size="sm" icon="star" label="Star"/><IconButton variant="ghost" size="sm" icon="more" label="More"/></Row></Row>
          <h2 class="ds-title">{current().title}</h2>
          <p class="ds-muted">Edited {current().date}</p>
          <div class="ds-prose"><p>{current().excerpt}</p><p>Apps on a whiteboard are usually 360–640px wide, so the list collapses into a single pane below 600px and the detail gains a back button.</p></div>
        </Stack></Content>}</Show>}/>
  </AppShell>;
}

const tasks = [
  {title: 'Review app layouts', due: 'Today', done: false, priority: 'High'},
  {title: 'Write dark mode notes', due: 'Today', done: true},
  {title: 'Pick an accent hue', due: 'Tomorrow', done: false},
  {title: 'Port starter to the kit', due: 'Fri', done: false},
];

export function Tasks() {
  const [items, setItems] = createSignal(tasks);
  const [filter, setFilter] = createSignal('open');
  const visible = () => items().filter(task => filter() === 'all' || !task.done);
  return <AppShell>
    <ActionBar>
      <Segmented label="Filter" value={filter()} onChange={setFilter} options={[{value: 'open', label: 'Open'}, {value: 'all', label: 'All'}]}/>
      <span class="ds-muted">{items().filter(task => !task.done).length} open</span><Spacer/>
      <Button variant="primary" size="sm"><Icon name="plus" size={14}/>Add</Button>
    </ActionBar>
    <Content><Stack gap={5}>
      <Section title="This week" actions={<Badge>{visible().length}</Badge>}>
        <ListGroup label="Tasks"><For each={visible()}>{task => <ListRow
          leading={<input type="checkbox" class="ds-checkbox" checked={task.done} aria-label={`Complete ${task.title}`}
            onChange={() => setItems(list => list.map(item => item === task ? {...item, done: !item.done} : item))}/>}
          title={<span style={{'text-decoration': task.done ? 'line-through' : undefined, color: task.done ? 'var(--ds-text-muted)' : undefined}}>{task.title}</span>}
          subtitle={`Due ${task.due}`} trailing={task.priority ? <Badge tone="warning">{task.priority}</Badge> : undefined}/>}</For></ListGroup>
      </Section>
      <Section title="Later"><Card><EmptyState icon="calendar" title="Nothing scheduled" description="Tasks without a due date land here."/></Card></Section>
    </Stack></Content>
  </AppShell>;
}

const photos = [
  {title: 'Harbour at dusk', meta: '3 photos', hue: 220}, {title: 'Studio desk', meta: '12 photos', hue: 40}, {title: 'Garden', meta: '8 photos', hue: 140},
  {title: 'Sketches', meta: '21 photos', hue: 300}, {title: 'Kyoto', meta: '64 photos', hue: 10}, {title: 'Receipts', meta: '5 photos', hue: 90},
];

export function Library() {
  const [view, setView] = createSignal('grid');
  return <AppShell>
    <ActionBar><span class="ds-heading">Albums</span><span class="ds-muted">{photos.length}</span><Spacer/>
      <Segmented label="View" iconsOnly value={view()} onChange={setView} options={[{value: 'grid', label: 'Grid', icon: 'grid'}, {value: 'list', label: 'List', icon: 'menu'}]}/></ActionBar>
    <Content>
      <Show when={view() === 'grid'} fallback={<ListGroup label="Albums"><For each={photos}>{photo => <ListRow icon="image" title={photo.title} subtitle={photo.meta} chevron onClick={() => {}}/>}</For></ListGroup>}>
        <CardGrid min={150}><For each={photos}>{photo => <Tile title={photo.title} description={photo.meta} onClick={() => {}}
          media={<div style={{width: '100%', height: '100%', background: `linear-gradient(135deg, oklch(.78 .08 ${photo.hue}), oklch(.6 .1 ${photo.hue + 40}))`}}/>}/>}</For></CardGrid>
      </Show>
    </Content>
  </AppShell>;
}

export function EventForm() {
  const [title, setTitle] = createSignal('');
  const [submitted, setSubmitted] = createSignal(false);
  const [remind, setRemind] = createSignal(true);
  return <AppShell>
    <Toolbar title="New event" onBack={() => {}} backLabel="Calendar"/>
    <FormSheet heading="Event details" description="Events appear on the calendar and on any whiteboard card for this app."
      onSubmit={event => {event.preventDefault(); setSubmitted(true);}}
      footer={<><Button>Cancel</Button><Button variant="primary" type="submit">Create event</Button></>}>
      <Field label="Title" error={submitted() && !title() ? 'Add a title' : undefined}>{field => <Input {...field} value={title()} onInput={event => setTitle(event.currentTarget.value)} placeholder="Design review"/>}</Field>
      <FieldRow>
        <Field label="Date">{field => <Input {...field} type="date" value="2026-11-14"/>}</Field>
        <Field label="Time">{field => <Input {...field} type="time" value="10:30"/>}</Field>
      </FieldRow>
      <Field label="Calendar">{field => <Select {...field}><option>Work</option><option>Personal</option></Select>}</Field>
      <Field label="Notes" hint="Markdown is supported.">{field => <Textarea {...field}/>}</Field>
      <Switch checked={remind()} onChange={setRemind} label="Remind me" description="15 minutes before it starts."/>
    </FormSheet>
  </AppShell>;
}

export function Settings() {
  const [sync, setSync] = createSignal(true);
  const [compact, setCompact] = createSignal(false);
  const [theme, setTheme] = createSignal('system');
  return <AppShell>
    <Content width="readable"><Stack gap={6}>
      <Section title="Account">
        <ListGroup><ListRow leading={<Avatar name="Sam Example"/>} title="Sam Example" subtitle="Local profile" chevron onClick={() => {}}/></ListGroup>
      </Section>
      <Section title="Appearance" description="Apps follow Hydra’s theme unless you override it here.">
        <ListGroup>
          <ListRow title="Theme" trailing={<Segmented label="Theme" iconsOnly value={theme()} onChange={setTheme}
            options={[{value: 'light', label: 'Light', icon: 'sun'}, {value: 'dark', label: 'Dark', icon: 'moon'}, {value: 'system', label: 'Match Hydra', icon: 'monitor'}]}/>}/>
          <ListRow title={<Switch checked={compact()} onChange={setCompact} label="Compact rows"/>}/>
        </ListGroup>
      </Section>
      <Section title="Data">
        <ListGroup>
          <ListRow title={<Switch checked={sync()} onChange={setSync} label="Sync with whiteboard" description="Update cards when records change."/>}/>
          <ListRow icon="download" title="Export data" subtitle="JSON, 2.4 MB" chevron onClick={() => {}}/>
          <ListRow icon="trash" title={<span style={{color: 'var(--ds-danger)'}}>Delete all data</span>} chevron onClick={() => {}}/>
        </ListGroup>
      </Section>
    </Stack></Content>
  </AppShell>;
}

export function States() {
  return <AppShell>
    <Content><Stack gap={5}>
      <Section title="Loading"><ListGroup><For each={[0, 1, 2]}>{() => <ListRow title={<span class="g-skeleton" style={{width: '60%'}}/>} subtitle={<span class="g-skeleton" style={{width: '85%'}}/>}/>}</For></ListGroup></Section>
      <Section title="Empty"><Card><EmptyState icon="inbox" title="Inbox zero" description="New items from your connected apps show up here."><Button size="sm">Refresh</Button></EmptyState></Card></Section>
      <Section title="Error"><Banner tone="danger" title="Couldn’t load tasks" actions={<Button size="sm" variant="ghost">Retry</Button>}>The app gateway didn’t respond.</Banner></Section>
    </Stack></Content>
  </AppShell>;
}

const projectPages = [
  {value: 'overview', label: 'Overview', icon: 'grid'}, {value: 'tasks', label: 'Tasks', icon: 'check', count: 4},
  {value: 'files', label: 'Files', icon: 'folder'}, {value: 'people', label: 'People', icon: 'user'}, {value: 'settings', label: 'Settings', icon: 'settings'},
] as const;

export function MultiPage() {
  const [page, setPage] = createSignal<string>('overview');
  const [sync, setSync] = createSignal(true);
  return <AppShell>
    <NavBar label="Project pages" items={[...projectPages]} value={page()} onChange={setPage} actions={<IconButton variant="ghost" size="sm" icon="more" label="More"/>}/>
    <Show when={page()} keyed>{current => <Content>
      <Show when={current === 'overview'}><Stack gap={5}>
        <CardGrid min={120}><For each={[['4', 'Open tasks'], ['12', 'Files'], ['3', 'People']]}>{([value, label]) =>
          <Card><div style={{padding: 'var(--ds-space-3) var(--ds-inset, 14px)'}}><p class="ds-title">{value}</p><p class="ds-muted">{label}</p></div></Card>}</For></CardGrid>
        <Section title="Recent"><ListGroup>
          <ListRow icon="note" title="Planting plan" subtitle="Edited 2h ago" chevron onClick={() => setPage('files')}/>
          <ListRow icon="check" title="Order soil" subtitle="Due tomorrow" chevron onClick={() => setPage('tasks')}/>
        </ListGroup></Section>
      </Stack></Show>
      <Show when={current === 'tasks'}><ListGroup label="Tasks"><For each={tasks}>{task =>
        <ListRow leading={<input type="checkbox" class="ds-checkbox" checked={task.done} aria-label={task.title}/>} title={task.title} subtitle={`Due ${task.due}`}/>}</For></ListGroup></Show>
      <Show when={current === 'files'}><CardGrid min={140}><For each={photos.slice(0, 4)}>{photo => <Tile title={photo.title} description={photo.meta} onClick={() => {}}
        media={<div style={{width: '100%', height: '100%', background: `linear-gradient(135deg, oklch(.78 .08 ${photo.hue}), oklch(.6 .1 ${photo.hue + 40}))`}}/>}/>}</For></CardGrid></Show>
      <Show when={current === 'people'}><ListGroup><For each={['Ada Lovelace', 'Grace Hopper', 'Alan Kay']}>{(name, index) =>
        <ListRow leading={<Avatar name={name} tone={(['sage', 'peach', 'lilac'] as const)[index()]}/>} title={name} subtitle={index() ? 'Editor' : 'Owner'} chevron onClick={() => {}}/>}</For></ListGroup></Show>
      <Show when={current === 'settings'}><ListGroup><ListRow title={<Switch checked={sync()} onChange={setSync} label="Show on whiteboard" description="Keep a card for this project on the board."/>}/></ListGroup></Show>
    </Content>}</Show>
  </AppShell>;
}

type Item = {id: string; name: string; sku: string; status: 'In stock' | 'Low' | 'Out'; qty: number; price: number; updated: string; owner: string};
const inventory: Item[] = [
  {id: 'a', name: 'Linen notebook, A5 dotted', sku: 'NB-A5-D', status: 'In stock', qty: 142, price: 18, updated: '2026-11-11', owner: 'Ada Lovelace'},
  {id: 'b', name: 'Fountain pen, fine nib', sku: 'FP-F-01', status: 'Low', qty: 6, price: 64, updated: '2026-11-09', owner: 'Grace Hopper'},
  {id: 'c', name: 'Desk lamp', sku: 'DL-200', status: 'Out', qty: 0, price: 120, updated: '2026-10-30', owner: 'Alan Kay'},
  {id: 'd', name: 'Index cards (100)', sku: 'IC-100', status: 'In stock', qty: 380, price: 4.5, updated: '2026-11-12', owner: 'Ada Lovelace'},
  {id: 'e', name: 'Whiteboard markers, 8 colours', sku: 'WM-8', status: 'In stock', qty: 57, price: 12, updated: '2026-11-04', owner: 'Grace Hopper'},
  {id: 'f', name: 'Cork board 60×90', sku: 'CB-6090', status: 'Low', qty: 3, price: 45, updated: '2026-11-02', owner: 'Alan Kay'},
  {id: 'g', name: 'Sticky notes, pastel', sku: 'SN-P12', status: 'In stock', qty: 215, price: 7.25, updated: '2026-11-10', owner: 'Ada Lovelace'},
  {id: 'h', name: 'Archive box', sku: 'AB-L', status: 'Out', qty: 0, price: 9, updated: '2026-10-21', owner: 'Grace Hopper'},
];
const money = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'});
const day = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString('en-US', {month: 'short', day: 'numeric'});
const tone = {'In stock': 'success', Low: 'warning', Out: 'danger'} as const;
const inventoryColumns: TableColumn<Item>[] = [
  {key: 'name', header: 'Item', sortable: true, truncate: true, cell: item => <span class="g-cell-stack"><span>{item.name}</span><span class="ds-muted">{item.sku}</span></span>},
  {key: 'status', header: 'Status', sortable: true, cell: item => <Badge tone={tone[item.status]} dot>{item.status}</Badge>},
  {key: 'qty', header: 'Qty', sortable: true, align: 'end', width: '72px'},
  {key: 'price', header: 'Price', sortable: true, align: 'end', width: '88px', hideBelow: 480, cell: item => money.format(item.price)},
  {key: 'owner', header: 'Owner', sortable: true, hideBelow: 720, cell: item => <Row gap={2}><Avatar name={item.owner} size="sm"/>{item.owner.split(' ')[0]}</Row>},
  {key: 'updated', header: 'Updated', sortable: true, align: 'end', hideBelow: 720, width: '92px', cell: item => <span class="ds-muted">{day(item.updated)}</span>},
];

export function DataTable() {
  const [query, setQuery] = createSignal('');
  const [status, setStatus] = createSignal('all');
  const [selection, setSelection] = createSignal<Set<string>>(new Set());
  const rows = () => inventory.filter(item => (status() === 'all' || item.status === status()) && `${item.name} ${item.sku}`.toLowerCase().includes(query().toLowerCase()));
  return <AppShell>
    <ActionBar>
      <Show when={selection().size} fallback={<>
        <Input variant="minimal" leadingIcon="search" placeholder="Search items" aria-label="Search items" value={query()} onInput={event => setQuery(event.currentTarget.value)}/>
        <Select variant="minimal" aria-label="Status" value={status()} onChange={event => setStatus(event.currentTarget.value)}><option value="all">All</option><option>In stock</option><option>Low</option><option>Out</option></Select>
        <Button variant="primary" size="sm"><Icon name="plus" size={14}/>Add</Button>
      </>}>
        <span class="g-selection-count">{selection().size} selected</span>
        <Button size="sm" variant="ghost" onClick={() => setSelection(new Set<string>())}>Clear</Button>
        <Button size="sm"><Icon name="download" size={14}/>Export</Button>
        <Button size="sm" variant="danger"><Icon name="trash" size={14}/>Delete</Button>
      </Show>
    </ActionBar>
    <Table label="Inventory" variant="plain" fill columns={inventoryColumns} rows={rows()} rowKey={item => item.id}
      defaultSort={{key: 'updated', direction: 'desc'}} selection={selection()} onSelectionChange={setSelection}
      empty={<EmptyState icon="search" title="No matches" description="Try a different search or status."/>}
      footer={<><span>{rows().length} of {inventory.length} items</span><span>{money.format(rows().reduce((sum, item) => sum + item.qty * item.price, 0))} in stock value</span></>}/>
  </AppShell>;
}

type Invoice = {id: string; client: string; amount: number; due: string; status: 'Paid' | 'Sent' | 'Overdue' | 'Draft'};
const invoices: Invoice[] = [
  {id: 'INV-1042', client: 'Northwind Studio', amount: 4200, due: '2026-11-20', status: 'Sent'},
  {id: 'INV-1041', client: 'Harbour & Co.', amount: 1280.5, due: '2026-11-02', status: 'Overdue'},
  {id: 'INV-1040', client: 'Juniper Labs', amount: 860, due: '2026-10-28', status: 'Paid'},
  {id: 'INV-1043', client: 'Atlas Print', amount: 2310, due: '2026-12-01', status: 'Draft'},
];
const invoiceTone = {Paid: 'success', Sent: 'accent', Overdue: 'danger', Draft: 'neutral'} as const;
const invoiceColumns: TableColumn<Invoice>[] = [
  {key: 'client', header: 'Client', sortable: true, truncate: true},
  {key: 'id', header: 'Invoice', sortable: true, hideBelow: 720, cell: invoice => <code class="g-code">{invoice.id}</code>},
  {key: 'status', header: 'Status', sortable: true, cell: invoice => <Badge tone={invoiceTone[invoice.status]}>{invoice.status}</Badge>},
  {key: 'due', header: 'Due', sortable: true, hideBelow: 480, cell: invoice => day(invoice.due)},
  {key: 'amount', header: 'Amount', sortable: true, align: 'end', cell: invoice => money.format(invoice.amount)},
];

export function TableOptions() {
  const [density, setDensity] = createSignal<'comfortable' | 'compact'>('comfortable');
  const [narrow, setNarrow] = createSignal<'scroll' | 'stack'>('stack');
  const [active, setActive] = createSignal<string>();
  return <AppShell>
    <Content><Stack gap={5}>
      <Row gap={3}>
        <Segmented label="Density" value={density()} onChange={value => setDensity(value as 'comfortable' | 'compact')} options={[{value: 'comfortable', label: 'Comfortable'}, {value: 'compact', label: 'Compact'}]}/>
        <Segmented label="Below 480px" value={narrow()} onChange={value => setNarrow(value as 'scroll' | 'stack')} options={[{value: 'stack', label: 'Stack'}, {value: 'scroll', label: 'Scroll'}]}/>
      </Row>
      <Section title="Invoices" description="Click a row to open it. Columns hide by priority as the table narrows." actions={<Button size="sm" variant="ghost">View all</Button>}>
        <Table label="Invoices" columns={invoiceColumns} rows={invoices} rowKey={invoice => invoice.id} density={density()} narrow={narrow()}
          activeKey={active()} onRowClick={invoice => setActive(invoice.id)}/>
      </Section>
      <Section title="Line items">
        <Table label="Line items" density={density()} narrow={narrow()} rowKey={item => item.name} rows={[
          {name: 'Design sprint', hours: 32, rate: 110}, {name: 'Prototype review', hours: 6, rate: 110}, {name: 'Hosting (Nov)', hours: 1, rate: 40}]}
          columns={[{key: 'name', header: 'Description'}, {key: 'hours', header: 'Qty', align: 'end', width: '60px'},
            {key: 'rate', header: 'Rate', align: 'end', width: '80px', cell: line => money.format(line.rate)},
            {key: 'total', header: 'Total', align: 'end', width: '96px', sortValue: line => line.hours * line.rate, cell: line => <strong>{money.format(line.hours * line.rate)}</strong>}]}
          footer={<><span>Subtotal</span><strong style={{color: 'var(--ds-text)'}}>{money.format(32 * 110 + 6 * 110 + 40)}</strong></>}/>
      </Section>
      <Section title="Empty"><Table label="Payments" columns={invoiceColumns} rows={[]} rowKey={invoice => invoice.id}
        empty={<EmptyState icon="inbox" title="No payments yet" description="Payments appear here once an invoice is paid."/>}/></Section>
    </Stack></Content>
  </AppShell>;
}

export type Demo = {id: string; group: string; title: string; note: string; render: () => JSX.Element; height?: number; app: string; icon: string};
// Layout components own spacing (Box padding, Stack/Row/CardGrid space); css()
// from @hydra/app-kit/css styles the app's own elements with the same tokens.
const stat = {value: css({fontFamily: 'serif', fontSize: 'xl', lineHeight: 'tight'}), label: css({fontSize: 'sm', color: 'text-muted'})};
export function Composition() {
  const label = css({fontSize: 'xs', color: 'text-muted', fontFamily: 'mono'});
  const outline = css({outline: '[1px dashed var(--ds-accent)]', outlineOffset: '[-1px]', borderRadius: 'md'});
  return <AppShell>
    <ActionBar><Input variant="minimal" leadingIcon="search" placeholder="Search projects" aria-label="Search projects"/><Button variant="primary" size="sm"><Icon name="plus" size={14}/>New</Button></ActionBar>
    <Content><Stack space={6}>
      <Section title="Overview">
        <CardGrid min={120} space={3}><For each={[['12', 'Open'], ['4', 'Due this week'], ['38', 'Done']]}>{([value, name]) =>
          <Box padding="inset" surface="wash"><Stack space={1}><span class={stat.value}>{value}</span><span class={stat.label}>{name}</span></Stack></Box>}</For></CardGrid>
      </Section>
      <Section title="Box padding">
        <Stack space={2}>
          <Box padding="inset" surface="wash"><div class={outline}><code class={label}>padding="inset"</code></div></Box>
          <Box paddingInline="edge" paddingBlock={3} surface="wash"><div class={outline}><code class={label}>paddingInline="edge" paddingBlock={'{3}'}</code></div></Box>
          <Box padding={6} surface="wash"><div class={outline}><code class={label}>padding={'{6}'}</code></div></Box>
        </Stack>
      </Section>
      <Section title="Stack and Row space">
        <Row space={6} align="start">
          <For each={[1, 3, 5] as const}>{step => <Stack space={step}><code class={label}>{`space={${step}}`}</code><For each={[1, 2, 3]}>{() => <div class={css({height: '6', width: '12', bg: 'wash-strong', borderRadius: 'sm'})}/>}</For></Stack>}</For>
        </Row>
        <Row justify="between"><Row space={1}><Badge>Draft</Badge><Badge tone="accent">Design</Badge></Row><Row space={2}><Button size="sm" variant="ghost">Cancel</Button><Button size="sm" variant="primary">Publish</Button></Row></Row>
      </Section>
      <Section title="Class overrides props">
        <Stack space={2}>
          <Box padding={6} surface="wash" class={css({paddingBlock: '2'})}><div class={outline} id="g-override-box"><code class={label}>{'padding={6} + css({paddingBlock: "2"})'}</code></div></Box>
          <Stack space={6} class={css({gap: '1'})}><For each={[1, 2]}>{() => <div class={css({height: '3', bg: 'wash-strong', borderRadius: 'sm'})}/>}</For></Stack>
        </Stack>
      </Section>
    </Stack></Content>
  </AppShell>;
}

export const demos: Demo[] = [
  {id: 'foundations', app: 'Design system', icon: '🎨', group: 'Basics', title: 'Foundations', note: 'Colour tokens, type scale, radius and spacing. Every colour is derived from the hue, in both themes.', render: Foundations},
  {id: 'composition', app: 'Projects', icon: '📐', group: 'Basics', title: 'Spacing and composition', note: 'Box pads content (wash surface optional); Stack, Row and CardGrid own the space between children. css() from @hydra/app-kit/css styles the app’s own elements with the same tokens, and a class always overrides a spacing prop.', render: Composition, height: 900},
  {id: 'components', app: 'Design system', icon: '🎨', group: 'Basics', title: 'Components', note: 'Buttons, inputs, choices, navigation and feedback, adapted from Hydra’s shell design system.', render: Components},
  {id: 'states', app: 'Inbox', icon: '📥', group: 'Basics', title: 'States', note: 'Loading, empty and error patterns.', render: States, height: 560},
  {id: 'pages', app: 'Garden redesign', icon: '🌱', group: 'Layouts', title: 'Pages + nav bar', note: 'NavBar for apps with several pages, directly under Hydra’s title bar, with pinned actions on the right. Icons drop below 480px; the bar scrolls sideways when items don’t fit. With HydraRouter, give items an href.', render: MultiPage, height: 560},
  {id: 'table', app: 'Inventory', icon: '📦', group: 'Tables', title: 'Data table', note: 'Full-height table with sticky header, sorting, selection with bulk actions, and a summary footer. Columns hide by priority; below 480px it scrolls sideways with the first column pinned.', render: DataTable, height: 600},
  {id: 'table-options', app: 'Billing', icon: '🧾', group: 'Tables', title: 'Table options', note: 'Card tables inside a page: density, stacked or scrolling narrow mode, clickable rows, footer and empty state.', render: TableOptions, height: 860},
  {id: 'split', app: 'Notebook', icon: '📝', group: 'Layouts', title: 'List → detail', note: 'SplitView: side by side from 600px; one pane with a back button below. Click a note in a narrow frame.', render: NotesSplit, height: 600},
  {id: 'list', app: 'Tasks', icon: '✅', group: 'Layouts', title: 'Grouped list', note: 'ActionBar for filters and the primary action, then Sections of ListGroup rows.', render: Tasks, height: 600},
  {id: 'grid', app: 'Photos', icon: '🖼️', group: 'Layouts', title: 'Card grid', note: 'CardGrid fits as many columns as the width allows; tiles are buttons.', render: Library, height: 600},
  {id: 'form', app: 'Calendar', icon: '📅', group: 'Layouts', title: 'Form sheet', note: 'A sub-screen: Toolbar with a back button and the screen’s own title (never the app name), then a readable column of fields, a FieldRow that stacks when compact, and a pinned action bar.', render: EventForm, height: 640},
  {id: 'settings', app: 'Notebook', icon: '📝', group: 'Layouts', title: 'Settings', note: 'Inset groups with switches and navigation rows.', render: Settings, height: 640},
];
