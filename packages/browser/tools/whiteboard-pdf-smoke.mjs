import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import {samplePdf} from '../../whiteboard/tests/pdf-fixture.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/whiteboard-pdf-'));
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
const log = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
const pdfPath = path.join(artifacts, 'Field Guide.pdf'), largePath = path.join(artifacts, 'Large Atlas.pdf'), flatPath = path.join(artifacts, 'Flat Atlas.pdf');
// `large` groups pages (most tools do); `flat` lists every page at the top of the
// page tree, which makes pdf.js read nearly the whole file while opening.
const large = samplePdf(400, 'Page', 1800, 10), flat = samplePdf(400, 'Page', 1800, 0);
// Over the old 20 MiB cap: only uploadable through the native raw-byte channel.
const hugePath = path.join(artifacts, 'Huge Atlas.pdf'), huge = samplePdf(800, 'Page', 1800, 10);
await writeFile(pdfPath, samplePdf(40)); await writeFile(largePath, large); await writeFile(flatPath, flat); await writeFile(hugePath, huge);
let child, exited, cdp, shell;
const screenshots = [];
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl', '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain',
    '--enable-logging=stderr', '--window-size=1400,1000', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
  let error; child.on('error', value => {error = value;}); exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
  const active = await until('debugging port', async () => {if (error) throw error; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n'); cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await cdp.send('Runtime.enable', {}, shell);
  await until('ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!hydra.whiteboards"));
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;} finally {clearTimeout(kill); cdp?.socket.close();}
}
const evaluate = code => cdp.evaluate(shell, code);
async function shot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); screenshots.push(file);
}
const card = `${root}.querySelector('.wb-pdf-card')`;
// The toolbar's page field and total, e.g. "12 / 40".
const indicator = () => evaluate(`(()=>{const t=${card}?.querySelector('.wb-pdf-tools');return t&&!t.classList.contains('wb-pdf-tools-disabled')?t.querySelector('.wb-pdf-page').value+' '+t.querySelector('.wb-pdf-total').textContent:undefined})()`);
const tool = label => `${card}.querySelector('.wb-pdf-tools [aria-label="${label}"], .wb-pdf-find [aria-label="${label}"]')`;
const zoomLabel = () => evaluate(`${card}.querySelector('.wb-pdf-zoom').textContent`);
const findCount = () => evaluate(`${card}.querySelector('.wb-pdf-count')?.textContent`);
const framePoint = () => evaluate(`(()=>{const r=${card}.querySelector('iframe.wb-pdf-frame').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
// Real input through the shell's target: Chromium routes it to the reader frame.
async function press(key, code, keyCode, modifiers = 0) {
  for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code, windowsVirtualKeyCode: keyCode, modifiers}, shell);
}
async function clickFrame() {
  const point = await framePoint();
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount: 1}, shell);
}
const COMMAND = process.platform === 'darwin' ? 4 : 2;
const savedPosition = boardId => evaluate(`hydra.whiteboards.snapshot().find(b=>b.id===${JSON.stringify(boardId)})?.cards.find(c=>c.kind==='pdf')?.content`);
// The reader lives in an out-of-process chrome-untrusted frame; drive it through its own target.
// With the native file channel it is the offline `hydra-pdf` host, otherwise `hydra-app`.
const readerUrl = url => url.startsWith('chrome-untrusted://hydra-pdf/') || url.startsWith('chrome-untrusted://hydra-app/');
async function reader() {
  const target = await until('PDF reader frame', async () => (await cdp.send('Target.getTargets')).targetInfos
    .find(t => t.type === 'iframe' && readerUrl(t.url)), 20000);
  return cdp.attach(target.targetId);
}
const inFrame = (session, code) => cdp.evaluate(session, code);
const rendered = (session, page) => until(`page ${page} rendered`, () => inFrame(session, `(()=>{const p=document.querySelector('.page[data-page="${page}"]');
  return !!p && (p.querySelector('canvas')?.width || 0) >= p.clientWidth * devicePixelRatio - 1 && [...p.querySelectorAll('.textLayer span')].some(s=>s.textContent.includes('Page ${page}'))})()`), 30000);
async function drop(file, x = 120, y = 90) {
  const point = await evaluate(`(()=>{const r=${root}.querySelector('.wb-viewport').getBoundingClientRect();return {x:r.x+${x},y:r.y+${y}}})()`);
  const data = {items: [], files: [file], dragOperationsMask: 1};
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', {type, ...point, data}, shell);
}
// Records the longest gap between shell animation frames: a hang shows up as a long gap.
const watchShell = () => evaluate(`(()=>{const w=window.__pdfStall={max:0,last:performance.now(),on:true,start:performance.now(),long:[]};
  new PerformanceObserver(list=>{for(const e of list.getEntries())if(w.on)w.long.push({at:Math.round(e.startTime-w.start),ms:Math.round(e.duration),render:Math.round(e.renderStart-e.startTime),layout:Math.round(e.styleAndLayoutStart-e.startTime),blocking:Math.round(e.blockingDuration),scripts:(e.scripts||[]).map(x=>x.sourceFunctionName+'@'+(x.sourceURL||'').split('/').pop()+':'+Math.round(x.duration)).join(' ')})}).observe({type:'long-animation-frame'});
  const tick=t=>{const gap=t-w.last;if(gap>w.max){w.max=gap;w.at=Math.round(t-w.start)}w.last=t;if(w.on)requestAnimationFrame(tick)};requestAnimationFrame(tick);})()`);
const stallDetail = () => evaluate(`JSON.stringify({at:window.__pdfStall.at,long:window.__pdfStall.long})`);
const shellStall = () => evaluate(`(()=>{window.__pdfStall.on=false;return Math.round(window.__pdfStall.max)})()`);
const checks = [];
try {
  await start();
  const boardId = await evaluate(`(async () => {
    const boardId = crypto.randomUUID(); await hydra.whiteboards.client.dispatch('change',{type:'create',id:boardId});
    await hydra.whiteboards.client.dispatch('change',{type:'rename',id:boardId,title:'Reading list'});
    await hydra.workspaces.createTab('hydra-whiteboard://'+boardId); return boardId;
  })()`);
  await until('board', () => evaluate(`!!${root}.querySelector('.wb-viewport')`));
  // Drop the downloaded file on the canvas, as a user would from Finder.
  await drop(pdfPath);
  await until('PDF card', () => evaluate(`!!${card}`), 20000);
  const asset = await evaluate(`hydra.whiteboards.snapshot().find(b=>b.id===${JSON.stringify(boardId)}).assets[0]`);
  assert.equal(asset.mimeType, 'application/pdf'); assert.equal(asset.name, 'Field Guide.pdf');
  let frame = await reader();
  await rendered(frame, 1);
  await until('page indicator', async () => await indicator() === '1 / 40');
  assert.equal(await evaluate(`${card}.querySelector('iframe.wb-pdf-frame').getAttribute('sandbox')`), 'allow-scripts');
  checks.push('PDF renders in a sandboxed out-of-process frame');
  // Native builds read ranges straight from the browser process (no base64 board RPC).
  const native = await evaluate('hydra.whiteboards.native');
  assert.equal((await inFrame(frame, 'hydraPdf.state()')).native, native);
  if (native) {
    assert.ok((await evaluate(`${card}.querySelector('iframe.wb-pdf-frame').src`)).startsWith('chrome-untrusted://hydra-pdf/'));
    // The reader host has no network access: only board file ranges.
    const blocked = await inFrame(frame, `fetch('https://example.com/').then(()=>'loaded',()=>'blocked')`);
    assert.equal(blocked, 'blocked');
    checks.push('native file channel: reader fetches byte ranges directly; network blocked');
  }
  await shot('01-dropped-pdf-card');

  // Scroll partway into page 12; the card saves its position when scrolling settles.
  await inFrame(frame, `hydraPdf.scrollTo(12, .4)`);
  await rendered(frame, 12);
  await until('page 12 indicator', async () => await indicator() === '12 / 40');
  const saved = await until('saved position', async () => {const value = await savedPosition(boardId); return value && JSON.parse(value).page === 12 ? JSON.parse(value) : undefined;}, 10000);
  assert.ok(Math.abs(saved.offset - .4) < .02, JSON.stringify(saved));
  checks.push('scroll position saved');
  await shot('02-scrolled-to-page-12');

  // Revisit after a full restart: the reader reopens where it was left.
  await stop(); await start();
  // Hydra restores the open board tab; only open it if restoration did not.
  if (!await until('restored PDF card', () => evaluate(`!!${card}`), 8000).catch(() => false))
    await evaluate(`hydra.workspaces.createTab('hydra-whiteboard://${boardId}')`);
  await until('PDF card after restart', () => evaluate(`!!${card}`), 20000);
  assert.equal(await evaluate(`${root}.querySelectorAll('.wb-pdf-card').length`), 1);
  frame = await reader();
  await rendered(frame, 12);
  await until('restored indicator', async () => await indicator() === '12 / 40');
  const restored = await inFrame(frame, `(()=>{const s=document.getElementById('pages'),p=s.querySelector('.page[data-page="12"]');return (s.scrollTop-p.offsetTop)/p.offsetHeight})()`);
  assert.ok(Math.abs(restored - .4) < .02, String(restored));
  checks.push('position restored after restart');
  await shot('03-restored-after-restart');

  // Fullscreen re-lays out wider pages and keeps the same reading anchor.
  await evaluate(`${card}.querySelector('[aria-label="Fullscreen pane"]').click()`);
  await until('fullscreen', () => evaluate(`${card}.classList.contains('wb-fullscreen')`));
  await rendered(frame, 12);
  assert.equal(await indicator(), '12 / 40');
  assert.equal((await inFrame(frame, 'hydraPdf.state()')).position.page, 12);
  checks.push('fullscreen keeps position');
  await shot('04-fullscreen');
  await evaluate(`${card}.querySelector('[aria-label="Close fullscreen"]').click()`);
  await until('fullscreen closed', () => evaluate(`!${card}.classList.contains('wb-fullscreen')`));
  assert.equal(JSON.parse(await savedPosition(boardId)).page, 12);

  // Pinch (ctrl+wheel from a trackpad) zooms the document around the pointer.
  // Input hit-testing can lag the layout change from leaving fullscreen; resend until the reader reacts.
  const point = await framePoint();
  const pinched = await until('pinch zoom', async () => {
    const before = (await inFrame(frame, 'hydraPdf.state()')).scale;
    if (before > 1) return before;
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseWheel', ...point, deltaX: 0, deltaY: -50, modifiers: 2}, shell);
    await new Promise(resolve => setTimeout(resolve, 400));
    const after = (await inFrame(frame, 'hydraPdf.state()')).scale;
    return after > 1 ? after : undefined;
  });
  assert.ok(Math.abs(pinched - Math.exp(.5)) < .01, String(pinched));
  await until('toolbar zoom', async () => await zoomLabel() === '165%');
  await until('page re-rendered after zoom', async () => {const p = (await inFrame(frame, 'hydraPdf.state()')).position.page; return await rendered(frame, p).then(() => true);});
  const zoomed = await until('zoom saved', async () => {const value = JSON.parse(await savedPosition(boardId) || '{}'); return value.zoom ? value : undefined;}, 10000);
  assert.ok(Math.abs(zoomed.zoom - 1.65) < .02 && Math.abs(zoomed.page - 12) <= 1, JSON.stringify(zoomed));
  assert.ok(await inFrame(frame, `document.getElementById('pages').scrollWidth > document.getElementById('pages').clientWidth`), 'zoomed pages scroll horizontally');
  checks.push('pinch zooms the PDF around the pointer, re-renders sharply and saves the zoom');
  await shot('05-pinch-zoomed');
  // Toolbar zoom controls.
  await evaluate(`${tool('Fit width')}.click()`);
  await until('fit width', async () => await zoomLabel() === '100%');
  await evaluate(`${tool('Zoom in')}.click()`);
  await until('zoom in', async () => await zoomLabel() === '125%');
  await evaluate(`${tool('Zoom out')}.click()`);
  await until('zoom out', async () => await zoomLabel() === '100%');
  await until('fit saved', async () => JSON.parse(await savedPosition(boardId)).zoom === undefined, 10000);
  checks.push('toolbar zoom in, zoom out and fit width');
  // Page field jumps to a page.
  await evaluate(`(()=>{const i=${card}.querySelector('.wb-pdf-page');i.value='30';i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await until('jumped to page 30', async () => await indicator() === '30 / 40');
  await rendered(frame, 30);
  checks.push('page field jumps to a page');

  // Cmd+F inside the reader opens the toolbar's find field; results start at the current page.
  await clickFrame();
  await press('f', 'KeyF', 70, COMMAND);
  await until('find field', () => evaluate(`!!${card}.querySelector('.wb-pdf-find input')`));
  await cdp.send('Input.insertText', {text: 'fixture'}, shell);
  await until('find results', async () => await findCount() === '30 of 40', 20000);
  await until('selected highlight', () => inFrame(frame, `document.querySelector('.page[data-page="30"] .highlight.selected')?.textContent === 'fixture'`));
  assert.equal(await inFrame(frame, `document.querySelectorAll('.highlight').length >= 1`), true);
  await press('Enter', 'Enter', 13);
  await until('next result', async () => await findCount() === '31 of 40');
  // The selected match is scrolled into view (a third of the way down if it was off-screen).
  await until('scrolled to next result', () => inFrame(frame, `(()=>{const m=document.querySelector('.page[data-page="31"] .highlight.selected');if(!m)return false;const b=m.getBoundingClientRect();return b.top>=0&&b.bottom<=innerHeight})()`));
  await press('Enter', 'Enter', 13, 8);
  await until('previous result', async () => await findCount() === '30 of 40');
  await evaluate(`(()=>{const i=${card}.querySelector('.wb-pdf-find input');i.value='Page 3';i.dispatchEvent(new Event('input',{bubbles:true,composed:true}))})()`);
  await until('multi-word results', async () => /^\d+ of 11$/.test(await findCount() || ''), 20000);
  await shot('06-find-in-pdf');
  await evaluate(`(()=>{const i=${card}.querySelector('.wb-pdf-find input');i.value='no such words';i.dispatchEvent(new Event('input',{bubbles:true,composed:true}))})()`);
  await until('no results', async () => await findCount() === 'No results', 20000);
  await press('Escape', 'Escape', 27);
  await until('find closed', () => evaluate(`!${card}.querySelector('.wb-pdf-find')`));
  assert.equal(await inFrame(frame, `document.querySelectorAll('.highlight').length`), 0);
  checks.push('Cmd+F finds text across pages from the current page, highlights and steps through matches; Escape closes');

  // A large, heavy PDF opens without stalling the shell and loads only the ranges it needs.
  await evaluate(`(async()=>{for (const c of hydra.whiteboards.snapshot().find(b=>b.id===${JSON.stringify(boardId)}).cards) await hydra.whiteboards.client.dispatch('change',{type:'removeCard',id:${JSON.stringify(boardId)},cardId:c.id});})()`);
  await until('card removed', () => evaluate(`!${card}`));
  await until('reader frame closed', async () => !(await cdp.send('Target.getTargets')).targetInfos.some(t => t.type === 'iframe' && readerUrl(t.url)));
  await drop(largePath);
  // Measure from when the uploaded card appears: opening and reading, not the import.
  await until('large PDF card', () => evaluate(`!!${card}`), 60000);
  await watchShell();
  const opened = Date.now();
  frame = await reader();
  await rendered(frame, 1);
  const openMs = Date.now() - opened;
  await until('large indicator', async () => await indicator() === '1 / 400');
  const firstLoad = (await inFrame(frame, 'hydraPdf.state()')).received;
  await inFrame(frame, `hydraPdf.scrollTo(250, .2)`);
  await rendered(frame, 250);
  const stall = await shellStall(), received = (await inFrame(frame, 'hydraPdf.state()')).received;
  console.log(`Large PDF: ${large.length} bytes, first page in ${openMs} ms, first page loaded ${firstLoad} bytes, ${received} bytes after jumping to page 250, longest shell frame gap ${stall} ms`);
  assert.ok(firstLoad < large.length / 4, `first page loaded ${firstLoad} of ${large.length} bytes`);
  assert.ok(stall < 250, `shell stalled ${stall} ms`);
  checks.push(`large PDF (${(large.length / 1048576).toFixed(1)} MiB, 400 pages): first page loaded ${(firstLoad / 1048576).toFixed(2)} MiB; longest shell frame gap ${stall} ms`);
  await shot('08-large-pdf-page-250');

  // Worst case: a flat page tree streams most of the file through the shell's board RPC.
  const clear = `(async()=>{for (const c of hydra.whiteboards.snapshot().find(b=>b.id===${JSON.stringify(boardId)}).cards) await hydra.whiteboards.client.dispatch('change',{type:'removeCard',id:${JSON.stringify(boardId)},cardId:c.id});})()`;
  await evaluate(clear);
  await until('large card removed', () => evaluate(`!${card}`));
  await until('large reader closed', async () => !(await cdp.send('Target.getTargets')).targetInfos.some(t => t.type === 'iframe' && readerUrl(t.url)));
  await drop(flatPath);
  await until('flat PDF card', () => evaluate(`!!${card}`), 60000);
  await watchShell();
  const flatOpened = Date.now();
  frame = await reader();
  await rendered(frame, 1);
  const flatOpenMs = Date.now() - flatOpened;
  // Keep measuring until the reader stops requesting bytes.
  let flatReceived = -1;
  for (let tries = 0; tries < 60; tries++) {
    const now = (await inFrame(frame, 'hydraPdf.state()')).received;
    if (now === flatReceived) break;
    flatReceived = now; await new Promise(resolve => setTimeout(resolve, 1000));
  }
  await inFrame(frame, `hydraPdf.scrollTo(250, .2)`);
  await rendered(frame, 250);
  const flatStall = await shellStall();
  flatReceived = (await inFrame(frame, 'hydraPdf.state()')).received;
  console.log('Flat PDF shell detail', await stallDetail());
  console.log(`Flat PDF: ${flat.length} bytes, first page in ${flatOpenMs} ms, ${flatReceived} bytes read, longest shell frame gap ${flatStall} ms`);
  assert.ok(flatStall < 250, `shell stalled ${flatStall} ms on a flat PDF`);
  checks.push(`flat-tree PDF (${(flat.length / 1048576).toFixed(1)} MiB): read ${(flatReceived / 1048576).toFixed(1)} MiB, first page in ${flatOpenMs} ms; longest shell frame gap ${flatStall} ms`);

  // Replacing a card's file (as agents can) remounts the reader on the new document.
  const flatCard = await evaluate(`hydra.whiteboards.snapshot().find(b=>b.id===${JSON.stringify(boardId)}).cards.find(c=>c.kind==='pdf')`);
  const guide = await evaluate(`hydra.whiteboards.snapshot().find(b=>b.id===${JSON.stringify(boardId)}).assets.find(a=>a.name==='Field Guide.pdf')`);
  assert.ok(guide, 'Field Guide asset still on the board');
  await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'putCard',id:${JSON.stringify(boardId)},card:${JSON.stringify({...flatCard, assetId: guide.id, content: '{"page":3,"offset":0}'})}})`);
  await until('swapped indicator', async () => await indicator() === '3 / 40', 20000);
  frame = await reader();
  await rendered(frame, 3);
  assert.equal(await evaluate(`${card}.querySelector('.wb-pdf-bar span').textContent`), 'Field Guide.pdf');
  checks.push('replacing the PDF file reloads the reader at the new position');
  await shot('07-swapped-pdf-file');
  // Upload a PDF over the old 20 MiB cap: raw bytes are staged by the browser, then imported.
  let hugeStall, hugeUploadMs;
  if (native) {
    await evaluate(clear);
    await until('cards removed before huge upload', () => evaluate(`!${card}`));
    await watchShell();
    const uploading = Date.now();
    await drop(hugePath);
    await until('huge PDF card', () => evaluate(`!!${card}`), 120000);
    hugeUploadMs = Date.now() - uploading;
    frame = await reader();
    await rendered(frame, 1);
    await until('huge indicator', async () => await indicator() === '1 / 800');
    await inFrame(frame, `hydraPdf.scrollTo(700, .1)`);
    await rendered(frame, 700);
    hugeStall = await shellStall();
    const stored = await evaluate(`hydra.whiteboards.snapshot().find(b=>b.id===${JSON.stringify(boardId)}).assets.find(a=>a.name==='Huge Atlas.pdf')`);
    assert.equal(stored.byteSize, huge.length);
    console.log(`Huge PDF: ${huge.length} bytes uploaded in ${hugeUploadMs} ms, longest shell frame gap ${hugeStall} ms`);
    assert.ok(hugeStall < 250, `shell stalled ${hugeStall} ms uploading/reading a ${huge.length} byte PDF`);
    checks.push(`${(huge.length / 1048576).toFixed(1)} MiB PDF uploaded as raw bytes in ${hugeUploadMs} ms and read at page 700; longest shell frame gap ${hugeStall} ms`);
    await shot('09-huge-pdf-page-700');
  }
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({passed: true, native, screenshots, checks, openMs, firstLoad, received, stall, flatOpenMs, flatReceived, flatStall, hugeUploadMs, hugeStall}, null, 2));
  console.log('PASS: whiteboard PDFs', artifacts);
} catch (error) {await shot('failure').catch(() => {}); throw error;}
finally {await stop(); log.end(); events.end(); console.log('Screenshots:', screenshots);}
