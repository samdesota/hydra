// Markdown images in an agent's answer render inline: a Codex-generated local
// PNG, an inline data: image, and a web image fetched by the browser through
// chrome://image, while a missing web image and a file outside the
// conversation's folders fall back to their alt text. Run: node packages/browser/tools/agent-images-smoke.mjs
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {execFileSync} from 'node:child_process';
import https from 'node:https';
import {mkdir, mkdtemp, readFile, writeFile, chmod} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';
await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/agent-images-'));
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
// A stand-in for a Codex-generated image, saved where Codex saves them.
const codexHome = path.join(artifacts, 'codex-home'), generated = path.join(codexHome, 'generated_images', 'fixture-thread');
await mkdir(generated, {recursive: true});
const sweaterFile = path.join(generated, 'exec-sweater.png');
await writeFile(sweaterFile, await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480">
  <rect width="640" height="480" fill="#e9e1d4"/>
  <path d="M232 92 L280 72 Q320 104 360 72 L408 92 L500 160 L462 228 L420 204 L420 410 L220 410 L220 204 L178 228 L140 160 Z" fill="#f4ecdc" stroke="#cbbb9f" stroke-width="6" stroke-linejoin="round"/>
  <path d="M280 72 Q320 120 360 72" fill="none" stroke="#cbbb9f" stroke-width="10"/>
  ${Array.from({length: 7}, (_, i) => `<path d="M${248 + i * 24} 150 v240" stroke="#e2d6bf" stroke-width="8"/>`).join('')}
  <path d="M220 392 H420" stroke="#d8caae" stroke-width="18"/></svg>`)).png().toBuffer());
const swatch = (await sharp({create: {width: 48, height: 48, channels: 3, background: '#8a6f4d'}}).png().toBuffer()).toString('base64');
// A local HTTPS image host; the test browser ignores its self-signed certificate.
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
  '-keyout', path.join(artifacts, 'key.pem'), '-out', path.join(artifacts, 'cert.pem')], {stdio: 'ignore'});
const knit = await sharp({create: {width: 300, height: 200, channels: 3, background: '#b5523b'}}).png().toBuffer();
const webRequests = [];
const server = https.createServer({key: await readFile(path.join(artifacts, 'key.pem')), cert: await readFile(path.join(artifacts, 'cert.pem'))}, (request, response) => {
  webRequests.push(request.url);
  if (new URL(request.url, 'https://host').pathname === '/knit.png') {response.writeHead(200, {'content-type': 'image/png'}); response.end(knit);}
  else {response.writeHead(404); response.end();}
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const web = `127.0.0.1:${server.address().port}`;
const answer = 'Here’s your cream sweater reference—an AI-generated style image:\n\n'
  + `![Cream cable-knit sweater](${sweaterFile})\n\n`
  + `Yarn colour: ![Walnut swatch](data:image/png;base64,${swatch})\n\n`
  + `From the web: ![Rust knit](https://${web}/knit.png?size=large&tone=rust)\n\n`
  + `![Missing web image](https://${web}/missing.png)\n\n`
  + '![Private file](/etc/hosts)';
const executable = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(executable, `#!${process.execPath}
if (process.argv.includes('app-server')) {
  const {fixtureServer} = await import(${JSON.stringify(new URL('../../agents/tests/codex-fixture-server.mjs', import.meta.url).href)});
  await fixtureServer(); process.exit(0);
}
for await (const chunk of process.stdin) {}
const emit = value => process.stdout.write(JSON.stringify(value)+'\\n');
emit({type:'thread.started',thread_id:'fixture-thread'});
emit({type:'item.started',item:{id:'answer',type:'agent_message',phase:'final_answer',text:''}});
emit({type:'item.completed',item:{id:'answer',type:'agent_message',phase:'final_answer',text:${JSON.stringify(answer)}}});
emit({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}});
`); await chmod(executable, 0o755);
const log = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check',
  '--use-mock-keychain', '--enable-logging=stderr', '--ignore-certificate-errors', '--window-size=1100,800', 'about:blank'],
  {env: {...process.env, HYDRA_CODEX_BIN: executable, HYDRA_AGENT_FIXTURE: artifacts, CODEX_HOME: codexHome}, stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log); child.stderr.pipe(log);
const exited = new Promise(resolve => child.once('close', resolve));
let cdp, shell, page, launchError; child.on('error', e => {launchError = e;});
const dom = "document.querySelector('webui-browser-app').shadowRoot";
const evaluate = code => cdp.evaluate(page || shell, `(() => {const root = ${page ? 'document' : dom}; ${code}})()`);
const shots = [];
async function screenshot(name) {const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, page || shell); const f = path.join(artifacts, name + '.png'); await writeFile(f, Buffer.from(data, 'base64')); shots.push(f);}
async function click(selector) {
  const point = await evaluate(`const e=root.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({block:'nearest'}); const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point}, page || shell);
  for (const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type,button:'left',clickCount:1,...point}, page || shell);
}
try {
  const info = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = info.trim().split('\n'); cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true'"));
  await until('new tab control', () => evaluate('return !!root.querySelector(".new-tab");'));
  await evaluate('root.querySelector(".new-tab").click();');
  await until('launcher ready', () => evaluate("return root.querySelector('#launcher-results').getAttribute('aria-busy') === 'false' && !root.querySelector('.launcher-composer [aria-label=\"Model\"]').disabled;"));
  await click('#launcher-results [role=option]:last-child');
  const agent = await until('agent page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url.startsWith('chrome://hydra-agent/')));
  page = await cdp.attach(agent.targetId);
  await until('page ready', () => cdp.evaluate(page, "document.documentElement.dataset.hydraReady === 'true'"));
  await until('setup', () => evaluate("return !!root.querySelector('[aria-label=\"First prompt\"]');"));
  await until('models', () => evaluate("return root.querySelector('[data-select-trigger][aria-label=\"Model\"]')?.textContent.includes('Test model');"));
  await click('[aria-label="First prompt"]');
  await cdp.send('Input.insertText', {text: 'show a photo'}, page);
  await click('.agent-app .primary.send-button');
  await until('answer', () => evaluate("return !!root.querySelector('.final-response') && !root.querySelector('.stop-button');"), 30000);
  await until('response images load', () => evaluate("const images=[...root.querySelectorAll('.final-response .response-image img')]; return images.length === 3 && images.every(img => img.complete && img.naturalWidth > 0);"), 15000);
  assert.deepEqual(await evaluate("return [...root.querySelectorAll('.final-response .response-image img')].map(img => [img.alt, img.src.startsWith('data:') ? img.src.slice(0, 22) : img.src, img.naturalWidth]);"),
    [['Cream cable-knit sweater', 'data:image/png;base64,', 640], ['Walnut swatch', 'data:image/png;base64,', 48],
      ['Rust knit', `chrome://image/?url=${encodeURIComponent(`https://${web}/knit.png?size=large&tone=rust`)}`, 300]]);
  // A missing web image and a file outside the conversation's folders (never read) keep their alt text.
  await until('failed images fall back', () => evaluate("return [...root.querySelectorAll('.final-response .response-image-missing')].map(e => e.textContent).join('|') === 'Missing web image|Private file';"));
  assert.equal(await evaluate("return root.querySelector('.final-response .response-image-missing a')?.textContent;"), 'Missing web image');
  // The browser requested each web image once, with its query intact.
  assert.deepEqual(webRequests.sort(), ['/knit.png?size=large&tone=rust', '/missing.png']);
  await evaluate("root.querySelector('.final-response .response-image').scrollIntoView({block: 'start'});");
  await screenshot('01-response-images');
  await evaluate("root.querySelector('.final-response .response-image-missing').scrollIntoView({block: 'center'});");
  await screenshot('02-web-images-and-fallbacks');
  await click('.final-response .response-image');
  await until('image lightbox', () => evaluate("const img=root.querySelector('.attachment-lightbox[open] .attachment-lightbox-stage img'); return !!img && img.complete && img.naturalWidth > 0;"));
  assert.equal(await evaluate("return root.querySelector('.attachment-lightbox .attachment-name').textContent;"), 'Cream cable-knit sweater');
  await screenshot('03-response-image-lightbox');
  await click('.attachment-lightbox-close');
  await until('lightbox closed', () => evaluate("return !root.querySelector('.attachment-lightbox[open]');"));
  console.log('PASS'); console.log(shots.join('\n'));
} catch (e) {await screenshot('failure').catch(() => {}); console.log(shots.at(-1)); throw e;} finally {
  const kill = setTimeout(() => {if (child.exitCode === null) child.kill('SIGKILL');}, 5000);
  server.close(); await cdp?.send('Browser.close').catch(() => {}); cdp?.close?.();
  await exited; clearTimeout(kill);
}
