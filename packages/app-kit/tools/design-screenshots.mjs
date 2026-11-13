#!/usr/bin/env node
// Capture the design sandbox in an isolated headless Hydra. Build it first
// (`npm run design:build`). Writes PNGs to <repo>/.logs/app-kit-design-*.
import {spawn} from 'node:child_process';
import {createReadStream, createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, stat} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import sharp from 'sharp';
import {CDP, until} from '../../browser/tools/cdp.mjs';
import {repoRoot} from '../../browser/tools/paths.mjs';
import {browserBinary, displayArgs} from '../../browser/tools/test-browser.mjs';

const site = path.join(repoRoot, '.local/app-kit-design');
const shots = [
  ['foundations', 'theme=both&widths=480'],
  ['composition', 'theme=both&widths=360,640'],
  ['components', 'theme=both&widths=360,480'],
  ['states', 'theme=both&widths=360,640'],
  ['pages', 'theme=both&widths=360,480,640'],
  ['table', 'theme=light&widths=360,480,640,800'],
  ['table', 'theme=dark&widths=360,640,800'],
  ['table-options', 'theme=both&widths=360,640'],
  ['split', 'theme=light&widths=360,480,640,800'],
  ['split', 'theme=dark&widths=360,640,800&hue=160'],
  ['list', 'theme=both&widths=360,480,640'],
  ['grid', 'theme=both&widths=360,480,640'],
  ['form', 'theme=both&widths=360,480,640'],
  ['settings', 'theme=both&widths=360,640'],
];
const types = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.map': 'application/json'};
const server = createServer(async (request, response) => {
  const file = path.join(site, new URL(request.url, 'http://x').pathname.replace(/\/$/, '/index.html'));
  if (!file.startsWith(site) || !(await stat(file).catch(() => null))?.isFile()) {response.writeHead(404).end(); return;}
  response.writeHead(200, {'content-type': types[path.extname(file)] || 'application/octet-stream'});
  createReadStream(file).pipe(response);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}/`;

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs', 'app-kit-design-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl', '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1600,1000', 'about:blank'],
{stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
const exited = new Promise(resolve => child.once('close', resolve));
let cdp;
// Embedded tabs only capture their viewport, so scroll the gallery's main pane
// in tiles and stitch them. Capture mode hides the nav and unpins the controls.
async function captureMain(page, file) {
  await cdp.evaluate(page, "document.documentElement.classList.add('g-capture')");
  const box = await cdp.evaluate(page, `(() => {const main = document.querySelector('.g-main');
    return {width: main.scrollWidth, height: main.scrollHeight, tileWidth: main.clientWidth, tileHeight: main.clientHeight, view: innerWidth};})()`);
  const tiles = [];
  let scale = 1;
  for (let top = 0; top < box.height; top += box.tileHeight) for (let left = 0; left < box.width; left += box.tileWidth) {
    const at = await cdp.evaluate(page, `(() => {const main = document.querySelector('.g-main'); main.scrollTo(${left}, ${top});
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({left: main.scrollLeft, top: main.scrollTop}))));})()`);
    const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, page);
    const input = Buffer.from(data, 'base64');
    scale = (await sharp(input).metadata()).width / box.view;
    const crop = await sharp(input).extract({left: 0, top: 0, width: Math.round(box.tileWidth * scale), height: Math.round(box.tileHeight * scale)}).toBuffer();
    tiles.push({input: crop, left: Math.round(at.left * scale), top: Math.round(at.top * scale)});
  }
  await sharp({create: {width: Math.round(box.width * scale), height: Math.round(box.height * scale), channels: 4, background: '#ffffff'}})
    .composite(tiles).png().toFile(file);
  await cdp.evaluate(page, "document.documentElement.classList.remove('g-capture'); document.querySelector('.g-main').scrollTo(0, 0)");
}
try {
  const active = await until('debugging port', () => readFile(path.join(profile, 'DevToolsActivePort'), 'utf8'), 30000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const shellTarget = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type !== 'tab' && target.url.startsWith('chrome://webui-browser')));
  const shell = await cdp.attach(shellTarget.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  const start = `${origin}#foundations`;
  await cdp.evaluate(shell, `hydra.tabs.create(${JSON.stringify(start)})`);
  const pageTarget = await until('sandbox page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type === 'page' && target.url.startsWith(origin)));
  const page = await cdp.attach(pageTarget.targetId);
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, page);
  await until('sandbox ready', () => cdp.evaluate(page, "!!document.querySelector('.g-frame .ds-app')"));
  for (const [index, [id, query]] of shots.entries()) {
    await cdp.evaluate(page, `location.hash = ${JSON.stringify(`${id}?${query}`)}`);
    await until(`${id} rendered`, () => cdp.evaluate(page, `location.hash.startsWith(${JSON.stringify(`#${id}`)}) && document.querySelectorAll('.g-frame').length > 0`));
    const file = path.join(artifacts, `${String(index + 1).padStart(2, '0')}-${id}-${query.match(/theme=(\w+)/)[1]}.png`);
    await captureMain(page, file);
    console.log(file);
  }
  // Interaction: open a note in a compact frame and check the split view swaps panes.
  await cdp.evaluate(page, `location.hash = 'split?theme=light&widths=360,800'`);
  await until('split ready', () => cdp.evaluate(page, "document.querySelectorAll('.g-frame').length === 2"));
  await cdp.evaluate(page, "[...document.querySelectorAll('.g-frame')][0].querySelectorAll('.ds-list-row--action')[2].click()");
  const pane = await cdp.evaluate(page, "[...document.querySelectorAll('.g-frame')][0].querySelector('.ds-split-inner').dataset.pane");
  if (pane !== 'detail') throw new Error(`Expected compact split view to show detail, got ${pane}`);
  const visible = await cdp.evaluate(page, "getComputedStyle([...document.querySelectorAll('.g-frame')][0].querySelector('.ds-split-list')).display");
  if (visible !== 'none') throw new Error('Compact split view still shows the list beside the detail');
  const wideList = await cdp.evaluate(page, "getComputedStyle([...document.querySelectorAll('.g-frame')][1].querySelector('.ds-split-list')).display");
  if (wideList === 'none') throw new Error('Wide split view hid the list');
  const file = path.join(artifacts, '14-split-compact-detail.png');
  await captureMain(page, file);
  console.log(file);
  console.log('Split view: compact shows one pane after selection; wide keeps both.');
  // Interaction: switch pages with the nav bar in two frames.
  await cdp.evaluate(page, `location.hash = 'pages?theme=light&widths=360,640'`);
  await until('pages ready', () => cdp.evaluate(page, "document.querySelectorAll('.g-frame .ds-navbar').length === 2"));
  await cdp.evaluate(page, `(() => {const [compact, wide] = document.querySelectorAll('.g-frame');
    compact.querySelector('.ds-navbar-item[data-value="settings"]').click(); wide.querySelector('.ds-navbar-item[data-value="files"]').click();})()`);
  const current = await cdp.evaluate(page, "[...document.querySelectorAll('.g-frame')].map(frame => frame.querySelector('.ds-navbar-item[aria-current=page]').dataset.value).join()");
  if (current !== 'settings,files') throw new Error(`Nav bar did not switch pages: ${current}`);
  await captureMain(page, path.join(artifacts, '15-pages-switched.png'));
  console.log(path.join(artifacts, '15-pages-switched.png'));
  console.log('Nav bar: each frame switches pages independently.');
  // List + detail: focus the search field (outline only, no fill).
  await cdp.evaluate(page, `location.hash = 'split?theme=light&widths=360,800'`);
  await until('split ready for search', () => cdp.evaluate(page, "document.querySelectorAll('.g-frame .ds-split').length === 2"));
  const searchPoint = await cdp.evaluate(page, `(() => {const input = document.querySelectorAll('.g-frame')[1].querySelector('.ds-actionbar input');
    const r = input.getBoundingClientRect(); return {x: r.x + 20, y: r.y + r.height / 2};})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...searchPoint}, page);
  const search = await cdp.evaluate(page, `(() => {const input = document.querySelectorAll('.g-frame')[1].querySelector('.ds-actionbar input'), style = getComputedStyle(input);
    const resting = getComputedStyle(document.querySelector('.g-frame .ds-actionbar input'));
    return {focused: document.activeElement === input, focusFill: style.backgroundColor, restingFill: resting.backgroundColor, outline: style.boxShadow};})()`);
  if (!search.focused || !/rgba\(0, 0, 0, 0\)|transparent/.test(search.restingFill) || !/rgba\(0, 0, 0, 0\)|transparent/.test(search.focusFill) || search.outline === 'none')
    throw new Error('Search field: ' + JSON.stringify(search));
  const {data: searchShot} = await cdp.send('Page.captureScreenshot', {format: 'png'}, page);
  await (await import('node:fs/promises')).writeFile(path.join(artifacts, '30-split-search-focus.png'), Buffer.from(searchShot, 'base64'));
  console.log(path.join(artifacts, '30-split-search-focus.png'));
  console.log('Search: no fill at rest or focused; outline while focused.');
  // Minimal search over a table has no fill; form inputs keep theirs.
  await cdp.evaluate(page, `location.hash = 'table?theme=light&widths=640'`);
  await until('table ready', () => cdp.evaluate(page, "!!document.querySelector('.g-frame .ds-actionbar input')"));
  const tableFill = await cdp.evaluate(page, "getComputedStyle(document.querySelector('.g-frame .ds-actionbar input')).backgroundColor");
  if (!/rgba\(0, 0, 0, 0\)|transparent/.test(tableFill)) throw new Error('Table search has a fill: ' + tableFill);
  const selectFill = await cdp.evaluate(page, "getComputedStyle(document.querySelector('.g-frame .ds-actionbar select')).backgroundColor");
  if (!/rgba\(0, 0, 0, 0\)|transparent/.test(selectFill)) throw new Error('Table filter has a fill: ' + selectFill);
  await cdp.evaluate(page, `location.hash = 'form?theme=light&widths=640'`);
  await until('form ready', () => cdp.evaluate(page, "!!document.querySelector('.g-frame .ds-form .ds-input')"));
  const formFill = await cdp.evaluate(page, "getComputedStyle(document.querySelector('.g-frame .ds-form .ds-input')).backgroundColor");
  if (/rgba\(0, 0, 0, 0\)|transparent/.test(formFill)) throw new Error('Form input lost its fill');
  console.log('Inputs: minimal search over the table has no fill; form inputs keep the wash.');
  // A css() class overrides layout props (props are kit defaults, not inline styles).
  await cdp.evaluate(page, `location.hash = 'composition?theme=light&widths=640'`);
  await until('composition ready', () => cdp.evaluate(page, "!!document.querySelector('.g-frame #g-override-box')"));
  const override = await cdp.evaluate(page, `(() => {const box = getComputedStyle(document.querySelector('.g-frame #g-override-box').parentElement);
    const stack = getComputedStyle(document.querySelector('.g-frame #g-override-box').closest('.ds-stack').lastElementChild);
    return {top: box.paddingTop, inline: box.paddingLeft, gap: stack.rowGap};})()`);
  if (override.top !== '8px' || override.inline !== '24px' || override.gap !== '4px') throw new Error('Class did not override props: ' + JSON.stringify(override));
  console.log('Overrides: css() classes win over Box padding and Stack space props.');
  // Alignment: shaded shapes share one edge line; text shares one text line.
  for (const width of [360, 640]) {
    await cdp.evaluate(page, `location.hash = 'pages?theme=light&widths=${width}'`);
    await until('pages ready', () => cdp.evaluate(page, "document.querySelectorAll('.g-frame .ds-navbar').length === 1"));
    await cdp.evaluate(page, "document.querySelector('.g-frame .ds-navbar-item[data-value=overview]').click()");
    const lines = await cdp.evaluate(page, `(() => {
      const frame = document.querySelector('.g-frame'), left = element => Math.round(element.getBoundingClientRect().left);
      return {pill: left(frame.querySelector('.ds-navbar-item')), card: left(frame.querySelector('.ds-card')), row: left(frame.querySelector('.ds-list-row')),
        pillText: left(frame.querySelector('.ds-navbar-item > span')), label: left(frame.querySelector('.ds-section-heading h2')), rowText: left(frame.querySelector('.ds-list-icon'))};
    })()`);
    if (new Set([lines.pill, lines.card, lines.row]).size !== 1 || new Set([lines.pillText, lines.label, lines.rowText]).size !== 1)
      throw new Error(`Alignment at ${width}px: ` + JSON.stringify(lines));
    console.log(`Alignment ${width}px: shapes at ${lines.pill}px, text at +${lines.pillText - lines.pill}px`);
  }
  // Interaction: sort by quantity, select two rows (bulk bar appears), and check
  // that the compact frame hides low-priority columns.
  await cdp.evaluate(page, `location.hash = 'table?theme=light&widths=360,800'`);
  await until('table ready', () => cdp.evaluate(page, "document.querySelectorAll('.g-frame .ds-table').length === 2"));
  const tableResult = await cdp.evaluate(page, `(async () => {
    const [compact, wide] = document.querySelectorAll('.g-frame');
    const qty = [...wide.querySelectorAll('th')].find(th => th.textContent.trim() === 'Qty');
    qty.querySelector('button').click(); await new Promise(requestAnimationFrame);
    const values = [...wide.querySelectorAll('tbody tr')].map(row => Number(row.children[3].textContent));
    const boxes = wide.querySelectorAll('tbody .ds-checkbox'); boxes[0].click(); boxes[1].click(); await new Promise(requestAnimationFrame);
    const hidden = [...compact.querySelectorAll('th')].filter(th => getComputedStyle(th).display === 'none').map(th => th.textContent.trim());
    return {sort: qty.getAttribute('aria-sort'), ascending: values.every((value, index) => !index || values[index - 1] <= value),
      bulk: wide.querySelector('.g-selection-count')?.textContent, indeterminate: wide.querySelector('thead .ds-checkbox').indeterminate, hidden: hidden.join()};
  })()`);
  if (tableResult.sort !== 'ascending' || !tableResult.ascending || tableResult.bulk !== '2 selected' || !tableResult.indeterminate || tableResult.hidden !== 'Price,Owner,Updated')
    throw new Error('Table interaction failed: ' + JSON.stringify(tableResult));
  await captureMain(page, path.join(artifacts, '16-table-sorted-selected.png'));
  console.log(path.join(artifacts, '16-table-sorted-selected.png'));
  console.log('Table: sorts ascending, selection shows bulk actions, compact hides Price/Owner/Updated.');
} finally {
  const kill = setTimeout(() => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');}, 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); browserLog.end(); events.end(); server.close();}
}
