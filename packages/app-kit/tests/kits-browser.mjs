// The react-shadcn kit's starter in a real, headless Hydra: install, render,
// save through the gateway, live updates, saved routes, theme following and a
// whiteboard card. Screenshots go to .logs/app-kits-browser-*.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {buildApp} from '../tools/build.mjs';
import {loadKit} from '../tools/kits.mjs';
import {addComponents} from '../tools/registry.mjs';
import {CDP, until} from '../../browser/tools/cdp.mjs';
import {repoRoot} from '../../browser/tools/paths.mjs';
import {displayArgs, spawnBrowser} from '../../browser/tools/test-browser.mjs';
import '../../browser/tools/ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/app-kits-browser-'));
const source = path.join(artifacts, 'react-notebook');
await cp(path.join(repoRoot, 'packages/app-kit/kits/react-shadcn/starter'), source, {recursive: true});
const manifest = JSON.parse(await readFile(path.join(source, 'app.json'), 'utf8'));
await writeFile(path.join(source, 'app.json'), JSON.stringify({...manifest, name: 'React Notebook'}));
const {output} = await buildApp(source);
// A second app built from components added out of the kit's shadcn/ui library.
const gallerySource = path.join(artifacts, 'gallery');
await cp(path.join(repoRoot, 'packages/app-kit/kits/react-shadcn/starter'), gallerySource, {recursive: true});
await writeFile(path.join(gallerySource, 'app.json'), JSON.stringify({...manifest, id: 'gallery', name: 'Component gallery'}));
await addComponents(await loadKit(path.join(repoRoot, 'packages/app-kit'), 'react-shadcn'), gallerySource, ['accordion', 'calendar', 'progress', 'slider', 'radio-group', 'toggle-group', 'avatar', 'table', 'kbd', 'spinner']);
await writeFile(path.join(gallerySource, 'main.tsx'), `import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Accordion, AccordionContent, AccordionItem, AccordionTrigger} from '@/components/ui/accordion';
import {Avatar, AvatarFallback} from '@/components/ui/avatar';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Calendar} from '@/components/ui/calendar';
import {Card, CardContent, CardDescription, CardHeader, CardTitle} from '@/components/ui/card';
import {Kbd} from '@/components/ui/kbd';
import {Label} from '@/components/ui/label';
import {Progress} from '@/components/ui/progress';
import {RadioGroup, RadioGroupItem} from '@/components/ui/radio-group';
import {Slider} from '@/components/ui/slider';
import {Spinner} from '@/components/ui/spinner';
import {Switch} from '@/components/ui/switch';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import './app.css';
function Gallery() {
  const [date, setDate] = useState<Date | undefined>(new Date(2026, 10, 19));
  return <div id="gallery" className="grid gap-4 p-4 @3xl:grid-cols-2">
    <Card><CardHeader><CardTitle>Kits</CardTitle><CardDescription>Components from the bundled shadcn/ui library.</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-center gap-3"><Avatar><AvatarFallback>HY</AvatarFallback></Avatar><Badge>react-shadcn</Badge><Badge variant="secondary">solid-paper</Badge><Kbd>⌘K</Kbd><Spinner/></div>
        <Progress value={64}/>
        <Slider defaultValue={[40]} max={100}/>
        <RadioGroup defaultValue="react" className="flex gap-4">
          <div className="flex items-center gap-2"><RadioGroupItem value="react" id="react"/><Label htmlFor="react">React</Label></div>
          <div className="flex items-center gap-2"><RadioGroupItem value="solid" id="solid"/><Label htmlFor="solid">Solid</Label></div>
        </RadioGroup>
        <div className="flex items-center gap-3"><ToggleGroup type="single" variant="outline" defaultValue="week"><ToggleGroupItem value="day">Day</ToggleGroupItem><ToggleGroupItem value="week">Week</ToggleGroupItem><ToggleGroupItem value="month">Month</ToggleGroupItem></ToggleGroup><Switch defaultChecked/></div>
        <div className="flex gap-2"><Button>Primary</Button><Button variant="outline">Outline</Button><Button variant="destructive">Delete</Button></div>
        <Accordion type="single" collapsible defaultValue="what"><AccordionItem value="what"><AccordionTrigger>What is an app kit?</AccordionTrigger><AccordionContent>A way of building: framework, components, styling and a guide.</AccordionContent></AccordionItem><AccordionItem value="more"><AccordionTrigger>Can I add more?</AccordionTrigger><AccordionContent>Yes.</AccordionContent></AccordionItem></Accordion>
      </CardContent></Card>
    <div className="flex flex-col gap-4">
      <Calendar mode="single" selected={date} onSelect={setDate} defaultMonth={new Date(2026, 10, 1)} className="rounded-lg border"/>
      <Table><TableHeader><TableRow><TableHead>Kit</TableHead><TableHead>Framework</TableHead><TableHead className="text-right">Components</TableHead></TableRow></TableHeader>
        <TableBody><TableRow><TableCell>solid-paper</TableCell><TableCell>SolidJS</TableCell><TableCell className="text-right">Hydra UI</TableCell></TableRow><TableRow><TableCell>react-shadcn</TableCell><TableCell>React</TableCell><TableCell className="text-right">shadcn/ui</TableCell></TableRow></TableBody></Table>
    </div>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Gallery/>);
`);
const gallery = await buildApp(gallerySource);
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
const log = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const screenshots = [];
const root = "document.querySelector('webui-browser-app').shadowRoot";
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check',
  '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,1000', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
let launchError; child.on('error', error => {launchError = error;});
const exited = new Promise(resolve => child.once('close', resolve));
let cdp, shell;
async function shot(name) {
  await cdp.evaluate(shell, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await new Promise(resolve => setTimeout(resolve, 250)); // let tw-animate transitions finish
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const filename = path.join(artifacts, `${name}.png`); await writeFile(filename, Buffer.from(data, 'base64')); screenshots.push(filename);
}
async function click(session, expression, button = 'left') {
  const point = await cdp.evaluate(session, `(() => {const node=${expression};node.scrollIntoView({block:'center'});const r=node.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point}, session);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button, clickCount: 1, ...point}, session);
}
async function fill(session, expression, value) {
  await click(session, expression); await cdp.evaluate(session, `${expression}.select()`);
  await cdp.send('Input.insertText', {text: value}, session);
}
async function appFrames() {return (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type === 'iframe' && t.url.startsWith('chrome-untrusted://hydra-app/'));}
async function appFrame(exclude = []) {
  const target = await until('isolated app frame', async () => (await appFrames()).find(t => !exclude.includes(t.targetId)));
  const session = await cdp.attach(target.targetId);
  await until('React app rendered', () => cdp.evaluate(session, "!!document.querySelector('nav[aria-label=Sections]')"));
  return {session, targetId: target.targetId};
}
async function openAppPicker() {
  // Right-click empty board space; retry while the board finishes switching in.
  await until('card menu', async () => {
    const point = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect(); return {x:r.right-80,y:r.bottom-80};})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'right', clickCount: 1, ...point}, shell);
    await new Promise(resolve => setTimeout(resolve, 200));
    return cdp.evaluate(shell, `!!${element('.wb-context-menu')}?.matches(':popover-open')`);
  });
  await click(shell, `[...${element('.wb-context-menu')}.querySelectorAll('button')].find(button=>button.textContent==='New app')`);
  await until('Apps dialog', () => cdp.evaluate(shell, `${element('#hydra-apps')}.open`));
}
const setTheme = theme => cdp.evaluate(shell, `localStorage.setItem('hydra.design.theme', ${JSON.stringify(theme)}); window.dispatchEvent(new StorageEvent('storage', {key: 'hydra.design.theme', storageArea: localStorage}))`);
try {
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  await setTheme('light');

  // Install the built React app from a whiteboard's New app picker.
  const boardId = await cdp.evaluate(shell, `(async () => {
    const id=crypto.randomUUID(); await hydra.whiteboards.client.dispatch('change',{type:'create',id});
    await hydra.workspaces.createTab('hydra-whiteboard://'+id); return id;
  })()`);
  await until('whiteboard', () => cdp.evaluate(shell, `!!${element('.wb-viewport')}`));
  await openAppPicker();
  await fill(shell, element('[aria-label="Built app directory"]'), output);
  await click(shell, element('#hydra-apps button[type=submit]'));
  await until('consent', () => cdp.evaluate(shell, `${element('#hydra-code-consent')}.open`));
  await click(shell, element('#hydra-code-consent .ds-button--primary'));
  await until('installed', () => cdp.evaluate(shell, `${element('.apps-panel ul')}?.textContent.includes('React Notebook')`));
  await click(shell, `${element('.apps-panel li')}.querySelector('button')`);
  let {session: frame, targetId: tabFrame} = await appFrame();
  const appTab = await cdp.evaluate(shell, 'hydra.database.snapshot().tabs.find(tab => tab.url.startsWith("hydra-app://"))');
  const installationId = appTab.url.slice('hydra-app://'.length).split('/')[0];
  await until('empty notes', () => cdp.evaluate(frame, "document.body.textContent.includes('No notes yet')"));
  assert.equal(await cdp.evaluate(frame, "document.documentElement.dataset.theme"), 'light');
  await shot('01-react-app-tab-empty-light');

  // Write a note through shadcn Input/Textarea and a form submit (React onSubmit).
  await click(frame, "[...document.querySelectorAll('a')].find(link => link.textContent.includes('New note'))");
  await until('editor', () => cdp.evaluate(frame, "!!document.querySelector('input[name=title]')"));
  await fill(frame, "document.querySelector('[name=title]')", 'Kits are a way of building');
  await fill(frame, "document.querySelector('[name=body]')", 'This app is React with shadcn/ui and Tailwind, themed by Hydra.');
  await click(frame, "document.querySelector('button[type=submit]')");
  await until('saved note', () => cdp.evaluate(frame, "document.querySelector('[role=status]')?.textContent === 'Saved' && document.querySelector('nav[aria-label=Notes]')?.textContent.includes('way of building')"));
  assert.equal(await cdp.evaluate(frame, "document.querySelector('[name=title]').value"), 'Kits are a way of building', 'the editor keeps the draft across its first save');
  await until('server function stats', () => cdp.evaluate(frame, "document.querySelector('#note-stats')?.textContent === '17 words across 1 note'"));
  // The route is saved in the tab URL by HydraRouter.
  await until('route saved in the tab', async () => /^hydra-app:\/\/[^/]+\/notes\/[0-9a-f-]{36}$/.test(await cdp.evaluate(shell, `hydra.database.snapshot().tabs.find(tab => tab.id === ${JSON.stringify(appTab.id)})?.url`)));
  // Shadcn's semantic colours resolve from Hydra's tokens.
  const colours = () => cdp.evaluate(frame, `(() => {const style = getComputedStyle(document.body); const button = getComputedStyle(document.querySelector('button[type=submit]'));
    return {body: style.backgroundColor, text: style.color, primary: button.backgroundColor, pane: getComputedStyle(document.documentElement).getPropertyValue('--ds-pane').trim()};})()`);
  const light = await colours();
  assert.notEqual(light.body, 'rgba(0, 0, 0, 0)'); assert.notEqual(light.primary, 'rgba(0, 0, 0, 0)');
  await shot('02-react-app-tab-note-light');

  // A change from another view arrives through the live query (no polling).
  await cdp.evaluate(shell, `(async () => {
    const view = await hydra.apps.request({type:'open', id:${JSON.stringify(installationId)}});
    await hydra.apps.request({type:'call', capability:view.capability, operation:'dispatch', input:JSON.stringify({command:'saveNote',input:{id:crypto.randomUUID(),title:'Pushed from another view',body:'Live update'}})});
    await hydra.apps.request({type:'close', capability:view.capability});
  })()`);
  await until('cross-view push', () => cdp.evaluate(frame, "document.querySelector('nav[aria-label=Notes]')?.textContent.includes('Pushed from another view')"));

  // Hydra's theme reaches the app live; shadcn variables follow it.
  await setTheme('dark');
  await until('app follows dark theme', () => cdp.evaluate(frame, "document.documentElement.dataset.theme === 'dark'"));
  await new Promise(resolve => setTimeout(resolve, 400)); // shadcn buttons transition their colours
  const dark = await colours();
  assert.notEqual(dark.body, light.body); assert.notEqual(dark.text, light.text); assert.notEqual(dark.primary, light.primary);
  await shot('03-react-app-tab-note-dark');

  // Plain in-app navigation: the Files section.
  await click(frame, "[...document.querySelectorAll('nav[aria-label=Sections] a')].find(link => link.textContent === 'Files')");
  await until('files screen', () => cdp.evaluate(frame, "document.body.textContent.includes('No files yet')"));
  await until('files route saved', async () => (await cdp.evaluate(shell, `hydra.database.snapshot().tabs.find(tab => tab.id === ${JSON.stringify(appTab.id)})?.url`)).endsWith('/files'));
  await shot('04-react-app-files-dark');

  // Reopening the tab restores the saved route.
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(tab => tab.url.startsWith('hydra-whiteboard://')).id)`);
  await setTheme('light');
  await until('whiteboard', () => cdp.evaluate(shell, `!!${element('.wb-viewport')}`));
  // Add the app to the whiteboard as a narrower card.
  await openAppPicker();
  await until('installed apps loaded', () => cdp.evaluate(shell, `!!${element('.apps-panel li')}`));
  await click(shell, `[...${element('.apps-panel li')}.querySelectorAll('button')].find(button=>button.textContent==='Add to whiteboard')`);
  await until('app card', () => cdp.evaluate(shell, `!!${element('.wb-app-card iframe')}`));
  const board = await cdp.evaluate(shell, `hydra.whiteboards.snapshot().find(board=>board.id===${JSON.stringify(boardId)})`);
  const card = board.cards.find(item => item.kind === 'app');
  await cdp.evaluate(shell, `hydra.whiteboards.client.dispatch('change', {type:'patchCard', id:${JSON.stringify(boardId)}, cardId:${JSON.stringify(card.id)}, patch:{width:420, height:560}})`);
  const cardFrame = await appFrame([tabFrame]);
  await until('card shows notes', () => cdp.evaluate(cardFrame.session, "document.querySelector('nav[aria-label=Notes]')?.textContent.includes('way of building')"));
  await shot('05-react-app-whiteboard-card-light');
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(appTab.id)})`);
  await until('route restored on reopen', async () => {
    for (const target of (await appFrames()).filter(target => target.targetId !== cardFrame.targetId)) {
      const session = await cdp.attach(target.targetId);
      if (await cdp.evaluate(session, "document.body.textContent.includes('No files yet')")) return true;
    }
  });
  await shot('06-react-app-tab-reopened-files-light');
  // The library components follow Hydra's theme too.
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(tab => tab.url.startsWith('hydra-whiteboard://')).id)`);
  await openAppPicker();
  await fill(shell, element('[aria-label="Built app directory"]'), gallery.output);
  await click(shell, element('#hydra-apps button[type=submit]'));
  await until('consent', () => cdp.evaluate(shell, `${element('#hydra-code-consent')}.open`));
  await click(shell, element('#hydra-code-consent .ds-button--primary'));
  await until('gallery installed', () => cdp.evaluate(shell, `${element('.apps-panel ul')}?.textContent.includes('Component gallery')`));
  const before = (await appFrames()).map(target => target.targetId);
  await click(shell, `[...${root}.querySelectorAll('.apps-panel li')].find(item => item.textContent.includes('Component gallery')).querySelector('button')`);
  const galleryTarget = await until('gallery frame', async () => (await appFrames()).find(target => !before.includes(target.targetId)));
  const galleryFrame = await cdp.attach(galleryTarget.targetId);
  await until('gallery rendered', () => cdp.evaluate(galleryFrame, "!!document.querySelector('#gallery [data-slot=calendar]') && document.body.textContent.includes('What is an app kit?')"));
  await shot('07-shadcn-library-gallery-light');
  await setTheme('dark');
  await until('gallery dark', () => cdp.evaluate(galleryFrame, "document.documentElement.dataset.theme === 'dark'"));
  await shot('08-shadcn-library-gallery-dark');
  console.log(JSON.stringify({passed: true, artifacts, screenshots}, null, 2));
} catch (error) {
  console.error(error);
  try {await shot('failure');} catch {}
  process.exitCode = 1;
} finally {
  const kill = setTimeout(() => {if (child.pid && child.exitCode === null) child.kill('SIGKILL');}, 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;} finally {clearTimeout(kill); cdp?.socket.close();}
  await rm(profile, {recursive: true, force: true}).catch(() => {});
}
