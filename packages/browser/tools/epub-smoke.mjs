import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';
import {fixtureEpub} from '../../epub/tests/fixture.mjs';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'epub-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
let child, exited, cdp, shell;
let launches = 0;
const results = [];
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--restore-last-session',
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,950', ...(launches++ === 0 ? ['about:blank'] : [])], {stdio: ['ignore', 'pipe', 'pipe']});
  let launchError;
  child.on('error', error => {launchError = error;});
  exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type !== 'tab' && target.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close();}
}
async function check(name, action) {
  try {await action(); results.push({name, passed: true}); console.log('PASS', name);}
  catch (error) {results.push({name, passed: false, error: String(error.stack)}); throw error;}
  finally {await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2));}
}
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); console.log(file);
}
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
async function point(selector) {
  return cdp.evaluate(shell, `(() => {const node = ${element(selector)}; if (!node) throw new Error('Missing control'); const r = node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
}
async function revealControls() {
  const p = await point('.epub-top-edge');
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}, shell);
  await until('controls revealed', () => cdp.evaluate(shell, `getComputedStyle(${element('.epub-reader-controls')}).opacity === '1'`));
}
async function click(selector) {
  if (await cdp.evaluate(shell, `!!${element(selector)}?.closest('.epub-reader-controls')`)) await revealControls();
  await cdp.evaluate(shell, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  const p = await point(selector);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...p}, shell);
}
async function fill(selector, text) {
  await click(selector);
  await cdp.evaluate(shell, `${element(selector)}.select()`);
  await cdp.send('Input.insertText', {text}, shell);
}
async function saved() {await until('saved', () => cdp.evaluate(shell, `${element('.wb')}?.dataset.saveState === 'Saved locally'`));}
let fixtureBoardId;
async function board() {
  // Repository row order can change when the viewport test creates a second board.
  const value = await cdp.evaluate(shell, fixtureBoardId
    ? `hydra.whiteboards.snapshot().find(board => board.id === ${JSON.stringify(fixtureBoardId)})` : 'hydra.whiteboards.snapshot()[0]');
  fixtureBoardId ||= value?.id;
  return value;
}
async function key(key, code, windowsVirtualKeyCode, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code, windowsVirtualKeyCode, modifiers}, shell);
}

const fixturePath = path.join(artifacts, 'attention.epub');
await writeFile(fixturePath, fixtureEpub());
const books = () => cdp.evaluate(shell, `new Promise((resolve,reject) => {const req=indexedDB.open('hydra-books');req.onsuccess=()=>{const db=req.result,r=db.transaction('books').objectStore('books').getAll();r.onsuccess=()=>{resolve(r.result.map(({file,...book})=>book));db.close();};r.onerror=()=>reject(r.error);};})`);
const storedHighlights = () => cdp.evaluate(shell, `new Promise((resolve,reject) => {const req=indexedDB.open('hydra-books');req.onsuccess=()=>{const db=req.result,r=db.transaction('highlights').objectStore('highlights').getAll();r.onsuccess=()=>{resolve(r.result.sort((a,b)=>a.created-b.created));db.close();};r.onerror=()=>reject(r.error);};})`);
async function readerFrame() {
  return until('main reader frame', async () => {
    for (const target of (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.url.startsWith('chrome-untrusted://hydra-whiteboard-preview'))) {
      const frame = await cdp.attach(target.targetId);
      if (await cdp.evaluate(frame, `document.documentElement.dataset.embedded === 'false' && !!document.querySelector('main p')`).catch(() => false)) return frame;
    }
  });
}
async function frameClick(frame, expression) {
  const p = await cdp.evaluate(frame, `(() => {const n=${expression}; const r=n.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'left', clickCount:1, ...p}, frame);
}
// Drags across the first `words` characters of a paragraph with real mouse input.
async function selectText(frame, selector, length) {
  const [from, to] = await cdp.evaluate(frame, `(() => {const text=document.querySelector(${JSON.stringify(selector)}).firstChild, at=i=>{const r=document.createRange(); r.setStart(text,i); r.setEnd(text,i+1); const b=r.getBoundingClientRect(); return {x:b.x+1,y:b.y+b.height/2};}; return [at(0), at(${length})];})()`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...from}, frame);
  await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed', button:'left', buttons:1, clickCount:1, ...from}, frame);
  for (const step of [0.5, 1]) await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', button:'left', buttons:1, x:from.x+(to.x-from.x)*step, y:to.y}, frame);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased', button:'left', clickCount:1, ...to}, frame);
}
async function upload(file) {
  const {result} = await cdp.send('Runtime.evaluate', {expression: element('input[aria-label="Import EPUB"]')}, shell);
  await cdp.send('DOM.setFileInputFiles', {objectId: result.objectId, files: [file]}, shell);
}
async function chapter(index) {
  await click('[aria-label="Table of contents"]');
  await click(`.epub-toc button:nth-of-type(${index + 1})`);
}
async function readerReady() {
  await until('reader location', () => cdp.evaluate(shell, `${element('.epub-reader-title > span')}?.textContent !== 'Book' && !!${element('.epub-reading-area iframe')}`));
}
let bookId, boardId, mainPosition;
try {
  await start();
  await cdp.send('Runtime.enable', {}, shell);
  await check('launcher opens library and imports a compressed EPUB', async () => {
    // The first input right after startup can be dropped headlessly; retry until the launcher opens.
    await until('new tab launcher', async () => {if (!await cdp.evaluate(shell, `!!${element('.new-tab-popup')}`)) await click('.new-tab'); return cdp.evaluate(shell, `!!${element('.new-tab-popup')}`);});
    await until('library launcher', () => cdp.evaluate(shell, `Array.from(${root}.querySelectorAll('.launcher-result')).some(b=>b.textContent.includes('Library'))`));
    await until('launcher settled', () => cdp.evaluate(shell, `!${root}.textContent.includes('Loading models…') && ${element('.launcher-results')}.getAttribute('aria-busy') === 'false'`));
    await click('#' + await cdp.evaluate(shell, `Array.from(${root}.querySelectorAll('.launcher-result')).find(b=>b.textContent.includes('Library')).id`));
    await until('library', () => cdp.evaluate(shell, `!!${element('.epub-library')}`));
    await screenshot('library-empty');
    const libraryPoint = await point('.epub-library');
    const dragData = {items: [], files: [fixturePath], dragOperationsMask: 1};
    await cdp.send('Input.dispatchDragEvent', {type: 'dragEnter', ...libraryPoint, data: dragData}, shell);
    await until('EPUB drop target', () => cdp.evaluate(shell, `!!${element('.epub-drop')}`));
    await screenshot('library-drag');
    await cdp.send('Input.dispatchDragEvent', {type: 'drop', ...libraryPoint, data: dragData}, shell);
    await until('dragged EPUB imported', () => cdp.evaluate(shell, `!!${element('.epub-book')}`));
    assert.equal((await books()).length, 1); bookId = (await books())[0].id;
    await screenshot('library');
    // Exercise the actual button before supplying the fixture. CDP intercepts
    // the chooser in headless mode; native dialog forwarding still needs a
    // rebuilt binary and a desktop check.
    await cdp.send('Page.enable', {}, shell);
    await cdp.send('Page.setInterceptFileChooserDialog', {enabled: true}, shell);
    let chooser;
    const onChooser = event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Page.fileChooserOpened' && message.sessionId === shell) chooser = message.params;
    };
    cdp.socket.addEventListener('message', onChooser);
    try {
      await click('.epub-import');
      await until('Import EPUB opens the file chooser', () => chooser);
      assert.equal(chooser.mode, 'selectMultiple');
      await cdp.send('DOM.setFileInputFiles', {backendNodeId: chooser.backendNodeId, files: [fixturePath]}, shell);
    } finally {
      cdp.socket.removeEventListener('message', onChooser);
      await cdp.send('Page.setInterceptFileChooserDialog', {enabled: false}, shell);
    }
    await until('duplicate finished', () => cdp.evaluate(shell, `!${element('input[aria-label="Import EPUB"]')}.disabled`));
    assert.equal((await books()).length, 1);
    await click('.new-tab');
    await fill('.new-tab-popup textarea', 'Paying Attention');
    await until('imported EPUB launcher result', () => cdp.evaluate(shell, `${element('#launcher-option-0 strong')}?.textContent === 'The Art of Paying Attention' && ${element('#launcher-option-0 small')}?.textContent.includes('Hydra Test Library')`));
    await until('launcher shows the same cover icon as the sidebar', () => cdp.evaluate(shell, `${element('#launcher-option-0 img.book-cover-icon')}?.src.startsWith('data:image/svg+xml;base64,')`));
    await screenshot('launcher-book-result');
    await click('#launcher-option-0'); await readerReady();
    await until('book tab shows its cover', () => cdp.evaluate(shell, `Array.from(${root}.querySelectorAll('.tab-select')).some(row => row.textContent.includes('The Art of Paying Attention') && row.querySelector('img.book-cover-icon')?.complete && row.querySelector('img.book-cover-icon').src.startsWith('data:image/svg+xml;base64,'))`));
    assert.equal(await cdp.evaluate(shell, `Array.from(${root}.querySelectorAll('.tab-select')).some(row => row.textContent.includes('Library') && row.querySelector('.whiteboard-emoji')?.textContent === '📚')`), true, 'Library tab shows the library emoji');
    assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element('.epub-reader-controls')}).opacity`), '1');
    const opened = Date.now();
    await until('opening controls stay visible', () => Date.now() - opened >= 1200);
    assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element('.epub-reader-controls')}).opacity`), '1');
    await screenshot('reader-opening-controls');
    await screenshot('reader');
  });
  await check('reader follows live light and dark browser themes', async () => {
    const readerTarget = (await cdp.send('Target.getTargets')).targetInfos.find(target => target.url.startsWith('chrome-untrusted://hydra-whiteboard-preview'));
    const readerFrame = await cdp.attach(readerTarget.targetId);
    const setTheme = (value, hue) => cdp.evaluate(shell, `document.documentElement.dataset.theme=${JSON.stringify(value)}; ${root}.host.dataset.theme=${JSON.stringify(value)}; ${root}.host.style.setProperty('--ds-hue', ${JSON.stringify(String(hue))})`);
    await setTheme('dark', 15);
    await until('reader dark workspace hue', () => cdp.evaluate(readerFrame, `document.documentElement.dataset.theme === 'dark' && getComputedStyle(document.documentElement).getPropertyValue('--hue') === '15'`));
    const darkRose = await cdp.evaluate(readerFrame, `getComputedStyle(document.documentElement).backgroundColor`);
    await screenshot('reader-dark');
    await setTheme('dark', 145);
    await until('reader live workspace hue change', () => cdp.evaluate(readerFrame, `getComputedStyle(document.documentElement).getPropertyValue('--hue') === '145'`));
    assert.notEqual(await cdp.evaluate(readerFrame, `getComputedStyle(document.documentElement).backgroundColor`), darkRose);
    await setTheme('light', 145);
    await until('reader light workspace hue', () => cdp.evaluate(readerFrame, `document.documentElement.dataset.theme === 'light' && getComputedStyle(document.documentElement).getPropertyValue('--hue') === '145'`));
    await screenshot('reader-light');
  });
  await check('reader text appearance adjusts contrast, font and size, saved in profile preferences', async () => {
    const frame = await readerFrame();
    // The shell re-applies its own theme, so switch it through the system color scheme.
    const scheme = async value => {
      await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value}]}, shell);
      await until(`${value} reader`, () => cdp.evaluate(frame, `document.documentElement.dataset.theme === ${JSON.stringify(value)}`));
    };
    await scheme('light');
    const page = () => cdp.evaluate(frame, `(() => {const s=getComputedStyle(document.documentElement), b=getComputedStyle(document.body); return {theme: document.documentElement.dataset.theme, l: s.getPropertyValue('--ink-l'), font: b.fontFamily, size: b.fontSize, color: b.color, bg: s.backgroundColor};})()`);
    // Text lightness at contrast 0 / 50 / 100 (epub/src/model.ts readerInkTone).
    const tones = {light: {0: '0.6', 50: '0.27', 100: '0'}, dark: {0: '0.62', 50: '0.95', 100: '1'}};
    const toned = async contrast => {const value = await page(); return value.l === tones[value.theme][contrast];};
    const preference = () => cdp.evaluate(shell, "hydra.database.snapshot().preferences.find(p => p.id === 'profile')");
    const chapterLabel = () => cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent`);
    await click('[aria-label="Text appearance"]');
    await until('appearance panel', () => cdp.evaluate(shell, `!!${element('.epub-appearance input[type=range]')}`));
    assert.ok(await toned(50), 'default contrast keeps the default ink');
    const background = (await page()).bg;
    await screenshot('reader-appearance-panel');
    const slide = value => cdp.evaluate(shell, `(() => {const input=${element('.epub-appearance input[type=range]')}; input.value='${value}'; input.dispatchEvent(new Event('input', {bubbles:true})); input.dispatchEvent(new Event('change', {bubbles:true})); return true;})()`);
    await slide(100);
    await until('high contrast text', () => toned(100));
    await until('contrast saved in HyDB preferences', async () => (await preference())?.readerContrast === 100);
    assert.equal((await page()).bg, background, 'contrast leaves the page background alone');
    await screenshot('reader-appearance-high-contrast');
    await slide(0);
    await until('low contrast text', () => toned(0));
    await screenshot('reader-appearance-low-contrast');
    const before = await chapterLabel();
    await click('.epub-appearance .ds-menu-select-trigger');
    await until('font menu', () => cdp.evaluate(shell, `Array.from(${root}.querySelectorAll('.ds-menu-select-option')).some(o => o.textContent.includes('Iowan Old Style'))`));
    await screenshot('reader-appearance-font-menu');
    await click(`#${await cdp.evaluate(shell, `Array.from(${root}.querySelectorAll('.ds-menu-select-option')).find(o => o.textContent.includes('Iowan Old Style')).id`)}`);
    await until('book font applied', async () => (await page()).font.includes('Iowan Old Style'));
    await until('font saved in HyDB preferences', async () => (await preference())?.readerFont === 'book');
    for (let step = 0; step < 4; step++) await click('[aria-label="Larger text"]');
    await until('larger text applied', async () => (await page()).size === '23px');
    await until('size saved in HyDB preferences', async () => (await preference())?.readerFontSize === 23);
    assert.equal(await chapterLabel(), before, 'type changes keep the reading position');
    await screenshot('reader-appearance-book-font-larger');
    await click('[aria-label="Smaller text"]');
    await until('smaller text applied', async () => (await page()).size === '22px');
    await scheme('dark');
    await until('dark low contrast text', () => toned(0));
    await screenshot('reader-appearance-dark-low-contrast');
    await slide(100);
    await until('dark high contrast text', () => toned(100));
    await screenshot('reader-appearance-dark-high-contrast');
    await scheme('light');
    await click('.epub-appearance-reset');
    await until('appearance reset', async () => {const p = await preference(), v = await page(); return p?.readerContrast === 50 && p?.readerFont === 'serif' && p?.readerFontSize === 19 && await toned(50) && v.font.startsWith('Georgia') && v.size === '19px';});
    await click('[aria-label="Close appearance"]');
    await until('appearance closed', () => cdp.evaluate(shell, `!${element('.epub-appearance')}`));
    await cdp.send('Emulation.setEmulatedMedia', {features: []}, shell);
  });
  await check('quiet controls reveal at the top and placement has an icon tooltip', async () => {
    const readingBounds = await cdp.evaluate(shell, `JSON.stringify(${element('.epub-reading-area')}.getBoundingClientRect())`);
    await until('controls hidden', () => cdp.evaluate(shell, `getComputedStyle(${element('.epub-reader-controls')}).opacity === '0'`));
    await screenshot('reader-quiet');
    const top = await cdp.evaluate(shell, `(() => {const r=${element('.epub-top-edge')}.getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height};})()`);
    // The full reserved top margin reveals controls, including both outer edges
    // and the gap below the buttons. Crossing children must not hide them.
    for (const p of [{x:top.x+5,y:top.y+5}, {x:top.x+top.width-5,y:top.y+top.height-5}, {x:top.x+top.width/2,y:top.y+top.height-5}]) {
      await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...p}, shell);
      await until('whole top area reveals controls', () => cdp.evaluate(shell, `getComputedStyle(${element('.epub-reader-controls')}).opacity === '1'`));
    }
    const readerTarget = (await cdp.send('Target.getTargets')).targetInfos.find(t => t.url.startsWith('chrome-untrusted://hydra-whiteboard-preview'));
    const readerFrame = await cdp.attach(readerTarget.targetId);
    for (const y of [top.y + 2, top.y + top.height - 2]) {
      await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...(await point('[aria-label="Next page"]'))}, shell);
      await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', x:top.x + top.width/2, y}, shell);
      // A queued message from the iframe must not undo a newer top-area hover.
      await cdp.evaluate(readerFrame, `parent.postMessage({type:'epub-reading-pointer',value:Date.now()-1000}, '*')`);
      const settled = Date.now() + 250;
      await until('hover remains after fade duration', () => Date.now() >= settled);
      assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element('.epub-reader-controls')}).opacity`), '1');
    }
    await screenshot('reader-hover-padding');
    assert.equal(await cdp.evaluate(shell, `JSON.stringify(${element('.epub-reading-area')}.getBoundingClientRect())`), readingBounds);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', x:100, y:400}, shell);
    await until('leaving reader hides controls', () => cdp.evaluate(shell, `getComputedStyle(${element('.epub-reader-controls')}).opacity === '0'`));
    await revealControls();
    const p = await point('[aria-label="Place on whiteboard"]');
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}, shell);
    assert.equal(await cdp.evaluate(shell, `${element('[aria-label="Place on whiteboard"]')}.textContent`), '');
    assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element('[aria-label="Place on whiteboard"]')}.nextElementSibling).visibility`), 'visible');
    await screenshot('reader-controls-tooltip');
  });
  await check('TOC exploration preserves the bookmark through page turns and repeated jumps', async () => {
    await click('[aria-label="Next page"]');
    await until('initial bookmark', async () => (await books())[0].progress?.element > 0);
    mainPosition = (await books())[0].progress;
    const middle = await point('.epub-reading-area');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...middle}, shell);
    await until('controls hide after mouse use', () => cdp.evaluate(shell, `getComputedStyle(${element('.epub-reader-controls')}).opacity === '0'`));
    await cdp.evaluate(shell, `${element('[aria-label="Back to library"]')}.focus()`);
    await key('Tab', 'Tab', 9);
    await until('keyboard focus reveals controls', () => cdp.evaluate(shell, `getComputedStyle(${element('.epub-reader-controls')}).opacity === '1'`));
    await chapter(1);
    await until('preview chapter', () => cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent === 'A map of small things' && !!${element('.epub-resume')}`));
    assert.deepEqual((await books())[0].progress, mainPosition);
    await click('[aria-label="Next page"]');
    await chapter(2);
    await until('second preview', () => cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent === 'Returning home'`));
    assert.deepEqual((await books())[0].progress, mainPosition);
    await screenshot('reader-exploring');
    await click('.epub-resume button:first-of-type');
    await until('returned to bookmark', () => cdp.evaluate(shell, `!${element('.epub-resume')} && ${element('.epub-reader-title > span')}.textContent === 'The quiet shore'`));
    assert.deepEqual((await books())[0].progress, mainPosition);
    await chapter(1);
    await until('preview ready', () => cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent === 'A map of small things' && !!${element('.epub-resume')}`));
    await click('.epub-resume button:last-of-type');
    await until('adopted new place', async () => (await books())[0].progress?.href === 'EPUB/chapter1.xhtml');
    assert.equal(await cdp.evaluate(shell, `!!${element('.epub-resume')}`), false);
    await click('[aria-label="Next page"]');
    await until('normal reading resumes saving', async () => (await books())[0].progress?.element > 0);
    mainPosition = (await books())[0].progress;
    await click('[aria-label="Table of contents"]'); await screenshot('reader-contents');
    await click('[aria-label="Table of contents"]');
  });
  await check('book scripts and event handlers never execute', async () => {
    const targets = (await cdp.send('Target.getTargets')).targetInfos;
    const frameTarget = targets.find(t=>t.url.startsWith('chrome-untrusted://hydra-whiteboard-preview'));
    assert.ok(frameTarget);
    const frame = await cdp.attach(frameTarget.targetId);
    assert.equal(await cdp.evaluate(frame, `document.querySelectorAll('main script,main [onerror],main img[src^="http"]').length`), 0);
    assert.ok(await cdp.evaluate(frame, `document.querySelector('main h1').textContent.includes('map')`));
  });
  await check('whiteboard navigation is isolated from main progress', async () => {
    await click('[aria-label="Place on whiteboard"]');
    await until('whiteboard picker', () => cdp.evaluate(shell, `${element('.whiteboard-picker')}?.matches(':popover-open')`));
    await screenshot('reader-whiteboard-picker');
    await click('.whiteboard-picker [role=menuitem]:not([data-board-id])');
    await until('whiteboard reader', () => cdp.evaluate(shell, `!!${element('.wb-integration-content iframe')}`)); await readerReady();
    boardId = (await board()).id;
    assert.equal(JSON.parse((await board()).cards[0].content).data.location.href, 'EPUB/chapter1.xhtml');
    const beforeDrag = await cdp.evaluate(shell, `Number.parseFloat(${element('.wb-integration-card')}.style.left)`);
    const handle = await point('.epub-embedded .epub-reader-title');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...handle}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed', button:'left', clickCount:1, ...handle}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', button:'left', buttons:1, x:handle.x+36, y:handle.y+18}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased', button:'left', clickCount:1, x:handle.x+36, y:handle.y+18}, shell);
    await until('EPUB card moved from its title bar', () => cdp.evaluate(shell, `Number.parseFloat(${element('.wb-integration-card')}.style.left) > ${beforeDrag + 20}`));
    await chapter(2);
    await until('embed saved', async () => JSON.parse((await board()).cards[0].content).data.location.href === 'EPUB/chapter2.xhtml');
    assert.deepEqual((await books())[0].progress, mainPosition);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', x:100, y:400}, shell);
    await until('embedded opening preview elapsed', () => cdp.evaluate(shell, `!${element('.wb-card-frame')}.classList.contains('wb-card-frame-visible')`));
    await until('embedded controls faded together', () => cdp.evaluate(shell, `getComputedStyle(${element('.wb-card-frame-toolbar')}).opacity === '0'`));
    assert.equal(await cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent`), 'Returning home');
    const cardMiddle = await point('.epub-reading-area');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...cardMiddle}, shell);
    await until('whole EPUB card hover reveals unified toolbar', () => cdp.evaluate(shell, `getComputedStyle(${element('.wb-card-frame-toolbar')}).opacity === '1'`));
    assert.equal(await cdp.evaluate(shell, `${root}.querySelectorAll('.wb-integration-card > .wb-card-top').length`), 0);
    const embeddedFrameBeforeExit = await until('embedded EPUB hover frame', async () => {
      const targets = (await cdp.send('Target.getTargets')).targetInfos.filter(target => target.url.startsWith('chrome-untrusted://hydra-whiteboard-preview'));
      for (const target of targets) {const frame = await cdp.attach(target.targetId); if (await cdp.evaluate(frame, `document.documentElement.dataset.embedded === 'true'`)) return frame;}
    });
    await cdp.evaluate(embeddedFrameBeforeExit, `window.dispatchEvent(new PointerEvent('pointermove')); window.dispatchEvent(new PointerEvent('pointerout', {relatedTarget:null}))`);
    await until('fast iframe side exit fades unified toolbar', () => cdp.evaluate(shell, `getComputedStyle(${element('.wb-card-frame-toolbar')}).opacity === '0'`));
    await cdp.evaluate(shell, `new Promise(resolve => setTimeout(resolve, 250))`);
    assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element('.wb-card-frame-toolbar')}).opacity`), '0');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...cardMiddle}, shell);
    await until('iframe re-entry reveals unified toolbar', () => cdp.evaluate(shell, `getComputedStyle(${element('.wb-card-frame-toolbar')}).opacity === '1'`));
    assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element('.epub-embedded [aria-label="Table of contents"]')}).color`), await cdp.evaluate(shell, `getComputedStyle(${element('.wb-card-frame-default button')}).color`));
    const headerAlignment = await cdp.evaluate(shell, `(() => {const reader=${element('.wb-card-frame-toolbar')}.getBoundingClientRect(), card=${element('.wb-card-frame-default')}.getBoundingClientRect(), area=${element('.epub-reading-area')}.getBoundingClientRect(); return {readerHeight:reader.height, readerCenter:reader.y+reader.height/2, cardCenter:card.y+card.height/2, areaTop:area.top, readerBottom:reader.bottom};})()`);
    assert.equal(headerAlignment.readerHeight, 28);
    assert.ok(Math.abs(headerAlignment.readerCenter - headerAlignment.cardCenter) <= 2);
    assert.equal(headerAlignment.areaTop, headerAlignment.readerBottom - 1);
    const embeddedFrame = await until('embedded EPUB frame', async () => {
      const targets = (await cdp.send('Target.getTargets')).targetInfos.filter(target => target.url.startsWith('chrome-untrusted://hydra-whiteboard-preview'));
      for (const target of targets) {const frame = await cdp.attach(target.targetId); if (await cdp.evaluate(frame, `document.documentElement.dataset.embedded === 'true'`)) return frame;}
    });
    assert.deepEqual(await cdp.evaluate(embeddedFrame, `(() => {const body=getComputedStyle(document.body), footer=getComputedStyle(document.querySelector('footer')); return {fontSize:body.fontSize,paddingTop:body.paddingTop,paddingBottom:body.paddingBottom,footerBottom:footer.bottom};})()`), {fontSize:'15px', paddingTop:'14px', paddingBottom:'38px', footerBottom:'8px'});
    assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element('.wb-card-frame-toolbar')}).borderBottomWidth`), '0px');
    await screenshot('whiteboard-passage');
    await click('[aria-label="Fullscreen pane"]');
    await until('fullscreen', () => cdp.evaluate(shell, `!!${element('[aria-label="Close fullscreen"]')}`));
    await screenshot('whiteboard-fullscreen');
    await click('[aria-label="Close fullscreen"]');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', x:100, y:400}, shell);
    await until('unified toolbar fades after pointer actions', () => cdp.evaluate(shell, `getComputedStyle(${element('.wb-card-frame-toolbar')}).opacity === '0'`));
  });
  await check('library and independent locations survive browser restart', async () => {
    await stop(); await start();
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(t=>t.url==='hydra-whiteboard://${boardId}').id)`);
    await until('restored embed', () => cdp.evaluate(shell, `!!${element('.wb-integration-content iframe')}`)); await readerReady();
    assert.equal(JSON.parse((await board()).cards[0].content).data.location.href, 'EPUB/chapter2.xhtml');
    assert.deepEqual((await books())[0].progress, mainPosition);
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(t=>t.url==='hydra-books://${bookId}').id)`);
    await readerReady();
    assert.equal(await cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent`), 'A map of small things');
    await screenshot('reader-restored');
    await chapter(2);
    await until('unsaved exploration', () => cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent === 'Returning home' && !!${element('.epub-resume')}`));
    await stop(); await start();
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(t=>t.url==='hydra-books://${bookId}').id)`);
    await readerReady();
    assert.equal(await cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent`), 'A map of small things');
    assert.deepEqual((await books())[0].progress, mainPosition);
    // The board's passage card is also a reader frame; target the tab's own reader.
    const frame = await readerFrame();
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'End', code:'End', windowsVirtualKeyCode:35}, frame);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyUp', key:'End', code:'End', windowsVirtualKeyCode:35}, frame);
    await until('reading up to the link saved', async () => (await books())[0].progress.element > mainPosition.element);
    mainPosition = (await books())[0].progress;
    const link = await cdp.evaluate(frame, `(() => {const r=document.querySelector('main a').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'left', clickCount:1, ...link}, frame);
    await until('link preview', () => cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent === 'Returning home' && !!${element('.epub-resume')}`));
    assert.deepEqual((await books())[0].progress, mainPosition);
  });
  await check('reader arrow keys turn pages and cross chapters from the book and toolbar', async () => {
    await chapter(0);
    await until('keyboard test chapter ready', () => cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent === 'The quiet shore'`));
    await click('.epub-resume button:last-of-type');
    await until('keyboard test reading resumed', () => cdp.evaluate(shell, `!${element('.epub-resume')}`));
    const target = (await cdp.send('Target.getTargets')).targetInfos.find(t => t.url.startsWith('chrome-untrusted://hydra-whiteboard-preview'));
    const frame = await cdp.attach(target.targetId);
    const press = async (key, code, virtual) => {
      for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code, windowsVirtualKeyCode: virtual}, frame);
    };
    await press('ArrowRight', 'ArrowRight', 39);
    await until('right arrow advances', () => cdp.evaluate(frame, 'Number(document.body.dataset.page) > 1'));
    assert.equal(await cdp.evaluate(frame, 'scrollY'), 0);
    assert.equal(await cdp.evaluate(frame, 'document.body.dataset.page'), '2');
    await screenshot('reader-paged-second');
    await press('ArrowLeft', 'ArrowLeft', 37);
    await until('left arrow returns', () => cdp.evaluate(frame, 'document.body.dataset.page === "1"'));
    await press('ArrowDown', 'ArrowDown', 40);
    await until('down arrow turns a page', () => cdp.evaluate(frame, 'Number(document.body.dataset.page) > 1'));
    await press('End', 'End', 35);
    await until('chapter end', () => cdp.evaluate(frame, 'document.body.dataset.page === document.body.dataset.pages'));
    await press('ArrowRight', 'ArrowRight', 39);
    await until('next chapter via keyboard', () => cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent === 'A map of small things'`));
    await press('ArrowLeft', 'ArrowLeft', 37);
    await until('previous chapter via keyboard', () => cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent === 'The quiet shore'`));
    await press('Home', 'Home', 36);
    await until('back at start', () => cdp.evaluate(frame, 'document.body.dataset.page === "1"'));
    await click('[aria-label="Next page"]');
    await until('toolbar advances', () => cdp.evaluate(frame, 'Number(document.body.dataset.page) > 1'));
    await key('ArrowLeft', 'ArrowLeft', 37);
    await until('arrow works with toolbar focused', () => cdp.evaluate(frame, 'document.body.dataset.page === "1"'));
    await key('PageDown', 'PageDown', 34);
    await until('page down works with toolbar focused', () => cdp.evaluate(frame, 'Number(document.body.dataset.page) > 1'));
    await key('PageUp', 'PageUp', 33);
    await until('page up returns', () => cdp.evaluate(frame, 'document.body.dataset.page === "1"'));
    await until('keyboard reading progress saved', async () => (await books())[0].progress?.element === 0);
    assert.equal(await cdp.evaluate(shell, `!!${element('.epub-resume')}`), false);
    await click('.epub-reading-area');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel', x:300, y:300, deltaX:0, deltaY:120}, frame);
    await until('wheel turns one page', () => cdp.evaluate(frame, 'document.body.dataset.page === "2"'));
    assert.equal(await cdp.evaluate(frame, 'scrollY'), 0);
    const readingPlace = (await books())[0].progress;
    await cdp.evaluate(shell, `${element('.epub-reading-area iframe')}.style.width = '480px'; ${element('.epub-reading-area iframe')}.style.flex = 'none'`);
    await until('reader reflowed', () => cdp.evaluate(frame, 'innerWidth === 480'));
    assert.deepEqual((await books())[0].progress, readingPlace);
    assert.equal(await cdp.evaluate(frame, 'scrollY'), 0);
    await screenshot('reader-paged-narrow');
    await cdp.evaluate(shell, `${element('.epub-reading-area iframe')}.style.width = ''; ${element('.epub-reading-area iframe')}.style.flex = ''`);
  });
  await check('selecting text creates colored, annotated highlights listed in the book and globally', async () => {
    let frame = await readerFrame();
    // The previous check's resize may still be reflowing; repeat Home until it lands.
    await until('first page', async () => {
      for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key:'Home', code:'Home', windowsVirtualKeyCode:36}, frame);
      await cdp.evaluate(frame, `new Promise(r => setTimeout(() => r(true), 150))`);
      return cdp.evaluate(frame, 'document.body.dataset.page === "1"');
    });
    await cdp.evaluate(frame, `new Promise(r => setTimeout(() => r(true), 300))`);
    await selectText(frame, '#p0', 46);
    await until('highlight popover', () => cdp.evaluate(frame, `!!document.querySelector('.hl-popover') && CSS.highlights.has('hl-yellow')`));
    await until('highlight saved', async () => (await storedHighlights()).length === 1);
    let [first] = await storedHighlights();
    assert.equal(first.text, 'The path beside the water changed with every visit', 'partial words snap to whole words');
    assert.equal(first.color, 'yellow'); assert.equal(first.bookId, bookId); assert.equal(first.href, 'EPUB/chapter0.xhtml');
    assert.equal(await cdp.evaluate(frame, `getSelection().isCollapsed`), true);
    const popover = await cdp.evaluate(frame, `(() => {const p=document.querySelector('.hl-popover').getBoundingClientRect(), r=document.createRange(), t=document.querySelector('#p0').firstChild; r.setStart(t,0); r.setEnd(t,51); return {popoverTop:p.top, textBottom:r.getBoundingClientRect().bottom};})()`);
    assert.ok(popover.popoverTop >= popover.textBottom, 'popover opens below the highlight');
    await frameClick(frame, `document.querySelector('.hl-swatch[data-color=blue]')`);
    await until('color saved', async () => (await storedHighlights())[0].color === 'blue');
    assert.equal(await cdp.evaluate(frame, `CSS.highlights.has('hl-blue') && !CSS.highlights.has('hl-yellow')`), true);
    await frameClick(frame, `document.querySelector('.hl-note')`);
    await cdp.send('Input.insertText', {text: 'Worth remembering on slow mornings'}, frame);
    await until('note saved', async () => (await storedHighlights())[0].note === 'Worth remembering on slow mornings');
    await screenshot('reader-highlight-popover');
    // Clicking plain text closes the popover; clicking the highlight reopens it.
    await frameClick(frame, `document.querySelector('#p3')`);
    await until('popover closed', () => cdp.evaluate(frame, `!document.querySelector('.hl-popover')`));
    await screenshot('reader-highlight');
    // Books that wrap paragraphs in <div>s (not reading blocks) still highlight.
    await selectText(frame, '#d0', 25);
    await until('div highlight saved', async () => (await storedHighlights()).length === 2);
    assert.equal((await storedHighlights())[1].text, 'Some books set every paragraph');
    assert.equal(await cdp.evaluate(frame, `[...(CSS.highlights.get('hl-blue') || [])].some(range => document.querySelector('#d0').contains(range.startContainer)) && !!document.querySelector('.hl-popover')`), true);
    await frameClick(frame, `document.querySelector('.hl-remove')`);
    await until('div highlight removed', async () => (await storedHighlights()).length === 1);
    await selectText(frame, '#p2', 60);
    await until('second highlight saved', async () => (await storedHighlights()).length === 2);
    assert.equal((await storedHighlights())[1].color, 'blue', 'new highlights reuse the last chosen color');
    await frameClick(frame, `document.querySelector('.hl-swatch[data-color=pink]')`);
    await until('second color', async () => (await storedHighlights())[1].color === 'pink');
    await frameClick(frame, `document.querySelector('#p4')`);
    await click('[aria-label="Highlights"]');
    await until('in-book pane', () => cdp.evaluate(shell, `${root}.querySelectorAll('.epub-hl-pane .epub-hl').length === 2`));
    assert.equal(await cdp.evaluate(shell, `${element('.epub-hl-pane .epub-hl-group h3')}.textContent`), 'Today');
    assert.equal(await cdp.evaluate(shell, `${element('.epub-hl-pane .epub-hl-note')}.value`), 'Worth remembering on slow mornings');
    await screenshot('reader-highlights-pane');
    await click('.epub-hl-pane .epub-hl-modes button:last-child');
    await until('chapter grouping', () => cdp.evaluate(shell, `${element('.epub-hl-pane .epub-hl-group h3')}.textContent === 'The quiet shore'`));
    await screenshot('reader-highlights-pane-chapter');
    // A note typed in the pane reaches storage too.
    await fill('.epub-hl-pane .epub-hl:last-child .epub-hl-note', 'Pane note');
    await until('pane note saved', async () => (await storedHighlights())[1].note === 'Pane note');
    await click('[aria-label="Close highlights"]');
    await click('[aria-label="Back to library"]');
    await until('library', () => cdp.evaluate(shell, `!!${element('.epub-library-sections')}`));
    assert.equal(await cdp.evaluate(shell, `hydra.database.snapshot().tabs.filter(t=>t.url.startsWith('hydra-books://library')).length`), 1, 'back to library reuses the library tab');
    await click('.epub-library-sections button:last-child');
    await until('highlights section', () => cdp.evaluate(shell, `${root}.querySelectorAll('.epub-highlights-page .epub-hl').length === 2 && ${element('.epub-library-sections [aria-selected=true]')}.textContent === 'Highlights'`));
    await until('section is in the tab URL', () => cdp.evaluate(shell, `hydra.database.snapshot().tabs.some(t=>t.url==='hydra-books://library/highlights' && t.title==='Highlights')`));
    assert.equal(await cdp.evaluate(shell, `!!${element('input[aria-label="Import EPUB"]')}`), false);
    assert.match(await cdp.evaluate(shell, `${element('.epub-highlights-page .epub-hl footer span')}.textContent`), /The Art of Paying Attention · The quiet shore/);
    await screenshot('highlights-tab-date');
    await click('.epub-highlights-page .epub-hl-modes button:last-child');
    await until('book grouping', () => cdp.evaluate(shell, `${element('.epub-highlights-page .epub-hl-group h3')}.textContent.startsWith('The Art of Paying Attention')`));
    await screenshot('highlights-tab-book');
    await click('.epub-highlights-page .epub-hl:last-child .epub-hl-quote');
    await readerReady();
    frame = await readerFrame();
    await until('reopened book paints highlights', () => cdp.evaluate(frame, `CSS.highlights.has('hl-blue') && CSS.highlights.has('hl-pink')`));
  });
  await check('highlights become whiteboard cards by drag, button and book links', async () => {
    const tabs = () => cdp.evaluate(shell, 'hydra.database.snapshot().tabs');
    const readerTab = (await tabs()).find(tab => tab.url === `hydra-books://${bookId}`);
    // A board without a tab, then the open board shown beside the book.
    const archiveId = await cdp.evaluate(shell, `(async()=>{const id=crypto.randomUUID();for (const input of [{type:'create',id},{type:'rename',id,title:'Archive'}]) await hydra.whiteboards.client.dispatch('change',input);return id;})()`);
    const notesId = await cdp.evaluate(shell, `(async()=>{const id=crypto.randomUUID();for (const input of [{type:'create',id},{type:'rename',id,title:'CTBD Notes'},{type:'setEmoji',id,emoji:'🏃'}]) await hydra.whiteboards.client.dispatch('change',input);return id;})()`);
    await cdp.evaluate(shell, `hydra.workspaces.openInPane('hydra-whiteboard://${notesId}', 'CTBD Notes', ${JSON.stringify(readerTab.id)}, 'right')`);
    await until('book beside whiteboard', () => cdp.evaluate(shell, `!!${element('.whiteboard-host .wb-viewport')} && !!${element('.epub-reading-area iframe')}`));
    await readerReady();
    const notes = () => cdp.evaluate(shell, `hydra.whiteboards.snapshot().find(board => board.id === ${JSON.stringify(notesId)})`);
    const cardData = card => JSON.parse(card.content);
    let frame = await readerFrame();
    await until('first page with highlight', async () => {
      for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key:'Home', code:'Home', windowsVirtualKeyCode:36}, frame);
      await cdp.evaluate(frame, `new Promise(r => setTimeout(() => r(true), 150))`);
      return cdp.evaluate(frame, `document.body.dataset.page === "1" && [...(CSS.highlights.get('hl-blue') || [])].some(range => range.getClientRects().length)`);
    });
    const [blue, pink] = await storedHighlights();
    const boardPoint = async (dx = 0, dy = 0) => {const p = await point('.whiteboard-host .wb-viewport'); return {x: p.x + dx, y: p.y + dy};};
    // Real pointer input from the shell: pressing a highlight in the sandboxed page drags it out.
    const frameRect = await cdp.evaluate(shell, `(() => {const r=${element('.epub-reading-area iframe')}.getBoundingClientRect(); return {x:r.x,y:r.y};})()`);
    const mark = await cdp.evaluate(frame, `(() => {const r=[...CSS.highlights.get('hl-blue')][0].getClientRects()[0]; return {x:r.x+Math.min(30,r.width/2),y:r.y+r.height/2};})()`);
    const from = {x: frameRect.x + mark.x, y: frameRect.y + mark.y}, to = await boardPoint(-60, -120);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...from}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed', button:'left', buttons:1, clickCount:1, ...from}, shell);
    for (const step of [0.05, 0.3, 0.6, 0.9, 1]) await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', button:'left', buttons:1, x: from.x + (to.x - from.x) * step, y: from.y + (to.y - from.y) * step}, shell);
    await until('drop target highlighted', () => cdp.evaluate(shell, `${element('.whiteboard-host .wb-viewport')}.dataset.cardDrop === 'over' && !!${element('.card-drag-ghost')}`));
    await screenshot('highlight-drag-from-book');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased', button:'left', clickCount:1, ...to}, shell);
    await until('highlight card dropped', async () => (await notes()).cards.length === 1);
    let card = (await notes()).cards[0];
    assert.equal(card.kind, 'integration');
    assert.deepEqual(cardData(card), {integrationId: 'hydra.epub', kind: 'highlight', version: 1, data: {bookId, highlightId: blue.id, text: blue.text, color: blue.color, location: blue.location}});
    const dropped = await until('dropped card rendered', () => cdp.evaluate(shell, `(() => {const r=${root}.querySelector('[data-card-id="${card.id}"]')?.getBoundingClientRect(); return r && {x:r.x+r.width/2, top:r.y};})()`));
    assert.ok(Math.abs(dropped.x - to.x) < 4 && dropped.top < to.y, 'the card is centred under the drop point');
    assert.equal(await cdp.evaluate(frame, `!document.querySelector('.hl-popover')`), true, 'a drag does not open the highlight popover');
    await until('highlight card shows text and note', () => cdp.evaluate(shell, `${element('.epub-hl-card blockquote p')}?.textContent === ${JSON.stringify(blue.text)} && ${element('.epub-hl-card .epub-hl-note')}.value === ${JSON.stringify(blue.note)}`));
    // Compact: no fullscreen action, and the card is exactly as tall as its quote and note.
    const fit = await until('card fits its content', () => cdp.evaluate(shell, `(() => {const card=${root}.querySelector('[data-card-id="${card.id}"]'), frame=card.querySelector('.wb-card-frame'); return Math.abs(card.clientHeight - frame.offsetHeight) <= 1 && {card: card.offsetHeight, fullscreen: !!card.querySelector('[aria-label="Fullscreen pane"]')};})()`));
    assert.equal(fit.fullscreen, false); assert.ok(fit.card < 200, `compact card height ${fit.card}`);
    await screenshot('highlight-card');
    // The note is the highlight's own note: editing it on the board updates the book.
    await fill('.epub-hl-card .epub-hl-note', 'Edited on the board');
    await until('card note saved to the highlight', async () => (await storedHighlights())[0].note === 'Edited on the board');
    // Drag an entry from the in-book highlights pane.
    await click('[aria-label="Highlights"]');
    await until('in-book pane', () => cdp.evaluate(shell, `${root}.querySelectorAll('.epub-hl-pane .epub-hl').length === 2`));
    await until('pane reflects the board note', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('.epub-hl-pane .epub-hl-note')].some(note => note.value === 'Edited on the board')`));
    const entry = await cdp.evaluate(shell, `(() => {const n=[...${root}.querySelectorAll('.epub-hl-pane .epub-hl')].find(n => n.querySelector('.epub-hl-quote').textContent === ${JSON.stringify(pink.text)}).querySelector('.epub-hl-quote'); const r=n.getBoundingClientRect(); return {x:r.x+20,y:r.y+r.height/2};})()`);
    const target = await boardPoint(-60, 160);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...entry}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed', button:'left', buttons:1, clickCount:1, ...entry}, shell);
    for (const step of [0.05, 0.4, 0.8, 1]) await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', button:'left', buttons:1, x: entry.x + (target.x - entry.x) * step, y: entry.y + (target.y - entry.y) * step}, shell);
    await screenshot('highlight-drag-from-pane');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased', button:'left', clickCount:1, ...target}, shell);
    await until('pane highlight dropped', async () => (await notes()).cards.length === 2);
    assert.equal(cardData((await notes()).cards[1]).data.highlightId, pink.id);
    // "Add to whiteboard" lists open whiteboards first, each with its icon.
    await click('.epub-hl-pane .epub-hl .epub-hl-board');
    await until('add to whiteboard picker', () => cdp.evaluate(shell, `${element('.whiteboard-picker')}?.matches(':popover-open')`));
    const rows = await cdp.evaluate(shell, `[...${root}.querySelectorAll('.whiteboard-picker [role=menuitem]')].map(row => ({id: row.dataset.boardId || '', title: row.textContent.trim(), open: !!row.querySelector('.whiteboard-picker-open'), emoji: row.querySelector('.whiteboard-emoji')?.textContent || '', icon: !!row.querySelector('.whiteboard-picker-icon svg, .whiteboard-picker-icon .whiteboard-emoji')}))`);
    assert.deepEqual(rows.map(row => row.open), [true, true, false, false], 'open whiteboards come first, then the rest, then New whiteboard');
    assert.ok(rows.every(row => row.icon), 'every row has an icon');
    assert.equal(rows.find(row => row.id === notesId).emoji, '🏃');
    assert.equal(rows[2].id, archiveId); assert.equal(rows[3].title, 'New whiteboard');
    await screenshot('highlight-add-to-whiteboard-picker');
    await click(`.whiteboard-picker [data-board-id="${notesId}"]`);
    await until('button placed a card', async () => (await notes()).cards.length === 3);
    await click('[aria-label="Close highlights"]');
    // Both book-link options open the book at the highlight.
    await click('.epub-hl-card .epub-hl-card-link');
    await until('book link menu', () => cdp.evaluate(shell, `${element('.epub-hl-card-menu')}?.matches(':popover-open')`));
    await screenshot('highlight-card-book-menu');
    await click('.epub-hl-card-menu [role=menuitem]:first-child');
    await until('opened as a passage card', async () => (await notes()).cards.some(card => !cardData(card).kind && cardData(card).data.location?.href === blue.location.href));
    const passage = (await notes()).cards.find(card => !cardData(card).kind);
    assert.deepEqual(cardData(passage).data, {bookId, location: blue.location});
    await chapter(2);
    await until('reader moved away', () => cdp.evaluate(shell, `${element('.epub-reader:not(.epub-embedded) .epub-reader-title > span')}.textContent === 'Returning home'`));
    await click('.epub-hl-card .epub-hl-card-link');
    await until('book link menu again', () => cdp.evaluate(shell, `${element('.epub-hl-card-menu')}?.matches(':popover-open')`));
    await click('.epub-hl-card-menu [role=menuitem]:last-child');
    await until('reader jumped to the highlight', () => cdp.evaluate(shell, `${element('.epub-reader:not(.epub-embedded) .epub-reader-title > span')}.textContent === 'The quiet shore'`));
    frame = await readerFrame();
    await until('highlight visible after jump', () => cdp.evaluate(frame, `[...(CSS.highlights.get('hl-blue') || [])].some(range => [...range.getClientRects()].some(r => r.right > 0 && r.left < innerWidth))`));
    await screenshot('highlight-card-open-tab');
    // Leave the note as the restart check expects it.
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(readerTab.id)})`);
    await fill('.epub-hl-card .epub-hl-note', blue.note);
    await until('note restored', async () => (await storedHighlights())[0].note === blue.note);
  });
  await check('highlights survive restart and can be cleared', async () => {
    await stop(); await start();
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(t=>t.url==='hydra-books://library/highlights').id)`);
    await until('restored highlights section', () => cdp.evaluate(shell, `${root}.querySelectorAll('.epub-highlights-page .epub-hl').length === 2 && ${element('.epub-library-sections [aria-selected=true]')}?.textContent === 'Highlights'`));
    await screenshot('library-highlights-restored');
    await click('.epub-library-sections button:first-child');
    await until('books section', () => cdp.evaluate(shell, `!!${element('.epub-book')} && hydra.database.snapshot().tabs.some(t=>t.url==='hydra-books://library')`));
    await screenshot('library-books-section');
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(t=>t.url==='hydra-books://${bookId}').id)`);
    await readerReady();
    const frame = await readerFrame();
    await until('restored highlights', () => cdp.evaluate(frame, `CSS.highlights.has('hl-blue')`));
    await chapter(0);
    await until('first chapter', () => cdp.evaluate(shell, `${element('.epub-reader-title > span')}.textContent === 'The quiet shore'`));
    const current = await readerFrame();
    await until('chapter painted on live text', () => cdp.evaluate(current, `[...(CSS.highlights.get('hl-blue') || [])].some(range => document.querySelector('#p0').contains(range.startContainer))`));
    await cdp.evaluate(current, `new Promise(r => setTimeout(() => r(true), 200))`);
    const hit = await cdp.evaluate(current, `(() => {const r=document.createRange(), t=document.querySelector('#p0').firstChild; r.setStart(t,2); r.setEnd(t,6); const b=r.getBoundingClientRect(); return {x:b.x+b.width/2,y:b.y+b.height/2};})()`);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'left', clickCount:1, ...hit}, current);
    await until('clicking a highlight reopens its popover', () => cdp.evaluate(current, `document.querySelector('.hl-note')?.value === 'Worth remembering on slow mornings'`));
    await frameClick(current, `document.querySelector('.hl-remove')`);
    await until('highlight cleared', async () => (await storedHighlights()).length === 1);
    assert.equal(await cdp.evaluate(current, `!document.querySelector('.hl-popover') && !CSS.highlights.has('hl-blue') && CSS.highlights.has('hl-pink')`), true);
    await screenshot('reader-highlight-cleared');
  });
  console.log('EPUB artifacts:', artifacts);
} catch (error) {console.error(await cdp?.evaluate(shell, `({reader:${element('.epub-reader')}?.className,focus:${element('.epub-reader-controls')}?.querySelector(':focus-visible')?.outerHTML})`).catch(()=>'')); await screenshot('failure').catch(()=>{}); console.error(await cdp?.evaluate(shell, `${root}.textContent`).catch(()=>'')); throw error;} finally {await stop(); browserLog.end(); events.end();}
