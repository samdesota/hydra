import {For, Show, createMemo, createSignal} from 'solid-js';
import {render} from 'solid-js/web';
import {Avatar, Badge, Button, Dialog, Field, HuePicker, Icon, Input, NavItem, Segmented, Toast, createTheme, type IconName, type ThemeMode} from '../design-system';
import {Actions, Empty, Fields, Foundations, Navigation, Notes, Overlays, Preferences, Specimen, Status, WorkspacePreview} from './specimens';
import '../design-system/components.css';
import './sandbox.css';

function Sandbox() {
  const theme = createTheme();
  const [category, setCategory] = createSignal('Overview');
  const [search, setSearch] = createSignal('');
  const [message, setMessage] = createSignal('');
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const [workspaceName, setWorkspaceName] = createSignal('');
  const [submitted, setSubmitted] = createSignal(false);
  const openDialog = () => {setWorkspaceName(''); setSubmitted(false); setDialogOpen(true);};
  const items = [
    {title: 'Buttons & actions', category: 'Actions', description: 'The right amount of emphasis.', keywords: 'button icon loading disabled sizes', render: () => <Actions notify={setMessage}/>},
    {title: 'Inputs & fields', category: 'Inputs', description: 'A clear place to start.', keywords: 'input select search error validation form', render: () => <Fields/>},
    {title: 'Selection & preferences', category: 'Inputs', description: 'Small controls, clear choices.', keywords: 'switch checkbox toggle', render: () => <Preferences/>},
    {title: 'Status & identity', category: 'Feedback', description: 'Useful signals at a glance.', keywords: 'badge avatar notification saved success warning danger', render: () => <Status/>},
    {title: 'Navigation', category: 'Navigation', description: 'A familiar sense of place.', keywords: 'segmented tabs sidebar nav', render: () => <Navigation/>},
    {title: 'Dialogs & toasts', category: 'Feedback', description: 'A moment of focus, or a quiet confirmation.', keywords: 'modal overlay toast feedback', render: () => <Overlays open={openDialog} notify={setMessage}/>},
    {title: 'Empty states', category: 'Feedback', description: 'Make the next step feel obvious.', keywords: 'empty card create workspace', render: () => <Empty open={openDialog}/>},
    {title: 'Long-form & read-only', category: 'Inputs', description: 'Room for a little more detail.', keywords: 'textarea notes disabled readonly', render: () => <Notes/>},
  ];
  const query = () => search().trim().toLowerCase();
  const matches = (text: string) => !query() || text.toLowerCase().includes(query());
  const visibleItems = createMemo(() => items.filter(item => (category() === 'Overview' || category() === item.category) && matches(`${item.title} ${item.description} ${item.keywords}`)));
  const showFoundations = () => ['Overview', 'Foundations'].includes(category()) && matches('foundations colors palette typography spacing tokens');
  const showPreview = () => ['Overview', 'Navigation'].includes(category()) && matches('workspace preview browser shell tabs sidebar');
  const navigation: {name: string; icon: IconName; count?: number}[] = [{name: 'Overview', icon: 'grid'}, {name: 'Foundations', icon: 'layers'}, {name: 'Actions', icon: 'plus', count: 1}, {name: 'Inputs', icon: 'sliders', count: 3}, {name: 'Navigation', icon: 'folder', count: 2}, {name: 'Feedback', icon: 'bell', count: 3}];
  return <div class="sandbox">
    <a class="skip-link" href="#library">Skip to components</a>
    <aside class="library-sidebar"><a class="brand" href="#" aria-label="Hydra design system home" onClick={e => {e.preventDefault(); setCategory('Overview'); setSearch('');}}><span class="brand-mark"><i/><i/><i/></span><span>hydra<span class="brand-subtitle">Design system</span></span></a>
      <p class="sidebar-label">Library</p><nav aria-label="Component categories"><For each={navigation}>{item => <NavItem active={category() === item.name} icon={item.icon} count={item.count} onClick={() => {setCategory(item.name); setSearch(''); window.scrollTo({top: 0});}}>{item.name}</NavItem>}</For></nav>
      <div class="sidebar-bottom"><div class="system-status"><span class="status-orbit"/><div><strong>A work in progress</strong><p>Made for a calmer browser.</p></div></div><div class="sidebar-footer"><span>Hydra UI</span><code>v0.1</code></div></div>
    </aside>
    <div class="library-body"><header class="library-toolbar"><div class="breadcrumb">Design system<Icon name="chevron" size={12}/><span>{category()}</span></div><div class="toolbar-controls"><div class="library-search"><Input leadingIcon="search" type="search" aria-label="Search components" placeholder="Find a component…" value={search()} onInput={e => setSearch(e.currentTarget.value)}/></div><Segmented label="Theme" iconsOnly value={theme.mode()} onChange={value => theme.setMode(value as ThemeMode)} options={[{value: 'light', label: 'Light theme', icon: 'sun'}, {value: 'dark', label: 'Dark theme', icon: 'moon'}, {value: 'system', label: 'System theme', icon: 'monitor'}]}/><HuePicker value={theme.hue()} onChange={theme.setHue}/><Avatar name="Sam Parker" size="sm"/></div></header>
      <main id="library" tabindex="-1"><div class="page-heading"><div><div class="heading-meta"><span class="eyebrow">HYDRA / INTERFACE KIT</span><Badge tone="accent">Version 0.1</Badge></div><h1>{category() === 'Overview' ? 'A calmer kind of chrome.' : category()}</h1><p>Thoughtful foundations for the spaces you browse.</p></div><Button onClick={openDialog}>Try a workspace<Icon name="arrow" size={16}/></Button></div>
        <Show when={showFoundations()}><section class="foundation-section" aria-label="Design foundations"><div class="section-label"><span>THE FOUNDATIONS</span><span>One language. Two themes.</span></div><Foundations/></section></Show>
        <Show when={visibleItems().length}><div class="section-label component-section-label"><span>THE COMPONENTS</span><span>Built in Solid. Ready to explore.</span></div><div class="specimen-grid"><For each={visibleItems()}>{item => <Specimen number={String(items.indexOf(item) + 1).padStart(2, '0')} title={item.title} description={item.description}>{item.render()}</Specimen>}</For></div></Show>
        <Show when={showPreview()}><section class="preview-section"><div class="section-label"><span>IN CONTEXT</span><span>A glimpse of the browser.</span></div><WorkspacePreview open={openDialog}/></section></Show>
        <Show when={!visibleItems().length && !showFoundations() && !showPreview()}><div class="search-empty"><Icon name="search" size={28}/><h2>No components found</h2><p>Try “button”, “input”, or “dialog”.</p><Button onClick={() => setSearch('')}>Clear search</Button></div></Show>
        <footer class="page-footer"><span>Less noise. More room.</span><span>HYDRA DESIGN SYSTEM <span class="footer-dot">·</span> 01</span></footer>
      </main>
    </div>
    <Dialog open={dialogOpen()} onClose={() => setDialogOpen(false)} title="A space for something new" description="Give your workspace a name. You can always change it later."><form onSubmit={event => {event.preventDefault(); setSubmitted(true); if (!workspaceName().trim()) return; setDialogOpen(false); setMessage(`“${workspaceName().trim()}” created in the sandbox`);}}>
      <Field label="Workspace name" error={submitted() && !workspaceName().trim() ? 'Give your workspace a name.' : undefined} hint="Keep work, life, and curiosity in their own spaces.">{attrs => <Input {...attrs} autofocus maxlength={60} value={workspaceName()} placeholder="e.g. Weekend projects" onInput={event => setWorkspaceName(event.currentTarget.value)}/>}</Field>
      <div class="dialog-preview"><span class="dialog-workspace-icon"><Icon name="folder" size={20}/></span><div><strong>{workspaceName().trim() || 'Your new workspace'}</strong><p>A fresh space, just for you.</p></div></div><p class="demo-disclaimer">Sandbox preview. Your browser tabs won’t change.</p><div class="dialog-actions"><Button variant="ghost" onClick={() => setDialogOpen(false)}>Cancel</Button><Button type="submit" variant="primary">Create workspace<Icon name="plus" size={15}/></Button></div>
    </form></Dialog><Toast message={message()} onDismiss={() => setMessage('')}/>
  </div>;
}
render(() => <Sandbox/>, document.getElementById('app')!);
