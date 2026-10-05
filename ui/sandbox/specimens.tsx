import {createSignal, For, type JSX} from 'solid-js';
import {Avatar, Badge, Button, Checkbox, Divider, EmptyState, Field, Icon, IconButton, Input, NavItem, Segmented, Select, Switch, Textarea} from '../design-system';

export function Actions(props: {notify: (message: string) => void}) {
  return <div class="specimen-stack">
    <div><p class="example-label">Emphasis</p><div class="example-row"><Button variant="primary" onClick={() => props.notify('Workspace created')}><Icon name="plus" size={15}/>New workspace</Button><Button onClick={() => props.notify('Changes saved')}>Save changes</Button><Button variant="ghost" onClick={() => props.notify('Changes discarded')}>Cancel</Button></div></div>
    <div><p class="example-label">Quiet actions</p><div class="example-row"><IconButton label="Add tab" icon="plus" onClick={() => props.notify('Tab added')}/><IconButton label="Search tabs" icon="search" onClick={() => props.notify('Search action selected')}/><IconButton label="Settings" icon="settings" variant="ghost" onClick={() => props.notify('Settings action selected')}/><span class="example-rule"/><Button size="sm" onClick={() => props.notify('Link copied (demo)')}><Icon name="copy" size={14}/>Copy link</Button><Button size="sm" variant="danger" onClick={() => props.notify('Tab removed (demo)')}>Remove</Button></div></div>
    <div><p class="example-label">States & sizes</p><div class="example-row"><Button size="sm" onClick={() => props.notify('Small button')}>Small</Button><Button size="lg" onClick={() => props.notify('Large button')}>Large</Button><Button disabled>Disabled</Button><Button loading>Saving</Button></div></div>
  </div>;
}
export function Fields() {
  const [name, setName] = createSignal('Studio');
  const [email, setEmail] = createSignal('hello@');
  const invalid = () => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email());
  return <div class="specimen-stack">
    <Field label="Workspace name" hint="A little space for your next big idea.">{attrs => <Input {...attrs} value={name()} onInput={e => setName(e.currentTarget.value)} placeholder="e.g. Studio"/>}</Field>
    <div class="example-columns"><Field label="Search tabs">{attrs => <Input {...attrs} leadingIcon="search" placeholder="Find something…" type="search"/>}</Field><Field label="Open new tabs in">{attrs => <Select {...attrs}><option>Current workspace</option><option>New workspace</option></Select>}</Field></div>
    <Field label="Email address" error={invalid() ? 'Enter a complete email address.' : undefined} hint="Looks good. This is a demo field.">{attrs => <Input {...attrs} type="email" value={email()} onInput={e => setEmail(e.currentTarget.value)}/>}</Field>
  </div>;
}
export function Preferences() {
  const [restore, setRestore] = createSignal(true);
  const [compact, setCompact] = createSignal(false);
  const [remember, setRemember] = createSignal(true);
  return <div class="specimen-stack">
    <Switch label="Pick up where you left off" description="Restore your tabs when Hydra opens." checked={restore()} onChange={setRestore}/><Divider/>
    <Switch label="Compact sidebar" description="A little more room for your tabs." checked={compact()} onChange={setCompact}/><Divider/>
    <div class="checkbox-stack"><Checkbox checked={remember()} onChange={setRemember}>Remember this workspace</Checkbox><Checkbox checked={false} disabled onChange={() => {}}>Managed by your organization</Checkbox></div>
  </div>;
}
export function Status() {
  return <div class="specimen-stack"><div><p class="example-label">At a glance</p><div class="example-row"><Badge dot tone="success">Saved</Badge><Badge dot tone="warning">Connecting</Badge><Badge dot tone="danger">Offline</Badge><Badge>Draft</Badge><Badge tone="accent">New</Badge></div></div>
    <Divider/><div class="identity-example"><div class="avatar-group"><Avatar name="Sam Parker"/><Avatar name="Alex Chen" tone="peach"/><Avatar name="Jordan Lee" tone="lilac"/></div><div><strong>A space for every side of you</strong><p>Work, personal, and everything between.</p></div></div>
    <div class="inline-note"><Icon name="check" size={17}/><span>All changes saved to this device.</span><kbd>⌘ S</kbd></div>
  </div>;
}
export function Navigation() {
  const [view, setView] = createSignal('all');
  const [page, setPage] = createSignal('Studio');
  const names = () => view() === 'saved' ? ['Reading list', 'Archive'] : ['Studio', 'Reading list', 'Archive'];
  return <div class="specimen-stack"><Segmented label="Tab filter" value={view()} onChange={value => { setView(value); setPage(value === 'saved' ? 'Reading list' : 'Studio'); }} options={[{value: 'all', label: 'All tabs'}, {value: 'saved', label: 'Saved'}]}/>
    <div class="nav-example"><For each={names()}>{name => <NavItem active={page() === name} onClick={() => setPage(name)} icon={name === 'Studio' ? 'grid' : 'folder'} count={name === 'Studio' ? 8 : name === 'Archive' ? 12 : 4}>{name}</NavItem>}</For></div>
  </div>;
}
export function Overlays(props: {open: () => void; notify: (message: string) => void}) {
  return <div class="overlay-example"><div class="mini-dialog"><span class="mini-dialog-icon"><Icon name="layers" size={22}/></span><div class="skeleton skeleton-title"/><div class="skeleton"/><div class="mini-dialog-actions"><span/><span/></div></div><p>Small moments. Clear decisions.</p><div class="example-row"><Button onClick={props.open}>Open dialog<Icon name="external" size={14}/></Button><Button variant="ghost" onClick={() => props.notify('Your workspace is ready')}>Show toast</Button></div></div>;
}
export function Empty(props: {open: () => void}) {
  return <EmptyState title="A fresh start" description="Keep your ideas together. Add a workspace and make it yours." icon="folder"><Button size="sm" onClick={props.open}><Icon name="plus" size={14}/>Create workspace</Button></EmptyState>;
}
export function Notes() {
  return <div class="specimen-stack"><Field label="Workspace notes" hint="Optional. Only visible to you.">{attrs => <Textarea {...attrs} placeholder="What are you working on?"/>}</Field><Field label="Workspace ID" hint="Read-only values stay selectable.">{attrs => <Input {...attrs} readOnly value="ws_studio_01"/>}</Field><Field label="Shared link">{attrs => <Input {...attrs} disabled placeholder="Sharing is unavailable"/>}</Field></div>;
}
export function WorkspacePreview(props: {open: () => void}) {
  const [workspace, setWorkspace] = createSignal('Studio');
  const [tab, setTab] = createSignal('Design exploration');
  const tabs = () => workspace() === 'Studio' ? ['Design exploration', 'Reference library', 'Project notes'] : workspace() === 'Personal' ? ['Weekend reading', 'Places to go'] : ['Typography', 'Interface details', 'Color studies'];
  return <div class="workspace-preview"><div class="preview-top"><div class="window-dots"><i/><i/><i/></div><div class="preview-workspaces"><For each={['Studio', 'Personal', 'Inspiration']}>{name => <button class={workspace() === name ? 'selected' : ''} onClick={() => {setWorkspace(name); setTab(name === 'Studio' ? 'Design exploration' : name === 'Personal' ? 'Weekend reading' : 'Typography');}}><Icon name={name === 'Studio' ? 'grid' : name === 'Personal' ? 'globe' : 'layers'} size={14}/>{name}</button>}</For><IconButton label="Create preview workspace" icon="plus" size="sm" variant="ghost" onClick={props.open}/></div></div>
    <div class="preview-body"><div class="preview-sidebar"><div class="preview-workspace-label">{workspace()}<Icon name="more" size={16}/></div><For each={tabs()}>{name => <NavItem active={tab() === name} onClick={() => setTab(name)} icon="globe">{name}</NavItem>}</For><Button variant="ghost" size="sm" onClick={props.open}><Icon name="plus" size={14}/>New workspace</Button><div class="preview-profile"><Avatar name="Sam Parker" size="sm"/><span>Your space</span><Badge dot tone="success">Local</Badge></div></div>
    <div class="preview-page"><span class="preview-page-symbol"><Icon name="layers" size={30}/></span><p class="eyebrow">{workspace()} / {tab()}</p><h3>Room to think.</h3><p>Your tabs, a little more together.</p><div class="preview-page-line"/><span class="preview-caption">Interactive shell preview</span></div></div>
  </div>;
}
export function Specimen(props: {number: string; title: string; description: string; children: JSX.Element; class?: string}) {
  return <section class={`specimen ds-card ${props.class || ''}`}><div class="specimen-heading"><div><h2>{props.title}</h2><p>{props.description}</p></div><span>{props.number}</span></div><div class="specimen-content">{props.children}</div></section>;
}
export function Foundations() {
  const colors = [{name: 'Canvas', token: 'canvas'}, {name: 'Surface', token: 'surface'}, {name: 'Subtle', token: 'surface-muted'}, {name: 'Border', token: 'border'}, {name: 'Accent', token: 'accent'}, {name: 'Text', token: 'text'}];
  return <div class="foundations"><div class="palette"><For each={colors}>{color => <div class="swatch"><span style={{background: `var(--ds-${color.token})`}}/><strong>{color.name}</strong><code>--ds-{color.token}</code></div>}</For></div><div class="type-specimen"><span class="type-sample">Aa</span><div><strong>System, by design.</strong><p>Native type. A 4px rhythm. Soft corners.</p><div class="type-scale"><span>12</span><span>13</span><span>15</span><span>24</span><span>36</span></div></div></div></div>;
}
