// A follow-up's answer follows the bottom for its first 300px, then holds so
// its start stays readable. Reaching the bottom never re-attaches; while the
// agent works, a "…" control jumps to the latest output once. Run: node packages/browser/tools/agent-scroll-smoke.mjs
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, chmod} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';
await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/agent-scroll-'));
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
const executable = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(executable, `#!${process.execPath}
import {access, readFile, writeFile} from 'node:fs/promises';
const root = process.env.HYDRA_AGENT_FIXTURE;
if (process.argv.includes('app-server')) {
  const {fixtureServer} = await import(${JSON.stringify(new URL('../../agents/tests/codex-fixture-server.mjs', import.meta.url).href)});
  await fixtureServer(); process.exit(0);
}
const number = Number(await readFile(root+'/count','utf8').catch(()=>'0'))+1;
await writeFile(root+'/count',String(number));
for await (const chunk of process.stdin) {}
const emit = value => process.stdout.write(JSON.stringify(value)+'\\n');
emit({type:'thread.started',thread_id:'fixture-thread'});
emit({type:'item.started',item:{id:'answer',type:'agent_message',phase:'final_answer',text:''}});
if (number === 1) {
  // An earlier answer fills the view, so the follow-up starts near the bottom.
  const text = Array.from({length: 40}, (_, i) => '- Earlier point ' + (i + 1) + '.').join('\\n');
  emit({type:'item.completed',item:{id:'answer',type:'agent_message',phase:'final_answer',text}});
  emit({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}});
  process.exit(0);
}
let text = '## A long answer\\n\\nThis is the **top of the response**. It should stay visible while the rest streams in below.\\n\\n';
emit({method:'item/agentMessage/delta',params:{itemId:'answer',delta:text}});
for (let i = 1; i <= 400 && !await access(root+'/finish').then(()=>true,()=>false); i++) {
  const delta = '- Paragraph ' + i + ': streaming output that keeps growing the transcript below the fold.\\n';
  text += delta; emit({method:'item/agentMessage/delta',params:{itemId:'answer',delta}});
  await new Promise(r => setTimeout(r, 120));
}
emit({type:'item.completed',item:{id:'answer',type:'agent_message',phase:'final_answer',text}});
emit({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}});
`); await chmod(executable, 0o755);
const log = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check',
  '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1100,800', 'about:blank'],
  {env: {...process.env, HYDRA_CODEX_BIN: executable, HYDRA_AGENT_FIXTURE: artifacts}, stdio: ['ignore', 'pipe', 'pipe']});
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
const wait = ms => new Promise(r => setTimeout(r, ms));
const host = "root.querySelector('.agent-host')";
const metrics = () => evaluate(`const h=${host}; const m=[...h.querySelectorAll('.user-message')].at(-1).getBoundingClientRect(), r=h.getBoundingClientRect(); return {top:h.scrollTop, max:h.scrollHeight-h.clientHeight, prompt:m.top-r.top};`);
async function wheel(deltaY) {
  const p = await evaluate(`const r=${host}.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+200};`);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY}, page);
}
try {
  const info = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = info.trim().split('\n'); cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true'"));
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);
  await until('new tab control', () => evaluate('return !!root.querySelector(".new-tab");'));
  await evaluate('root.querySelector(".new-tab").click();');
  await until('launcher ready', () => evaluate("return root.querySelector('#launcher-results').getAttribute('aria-busy') === 'false' && !root.querySelector('.launcher-composer [aria-label=\"Model\"]').disabled;"));
  await click('#launcher-results [role=option]:last-child');
  const target2 = await until('agent page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url.startsWith('chrome://hydra-agent/')));
  page = await cdp.attach(target2.targetId);
  await until('page ready', () => cdp.evaluate(page, "document.documentElement.dataset.hydraReady === 'true'"));
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, page);
  await until('setup', () => evaluate("return !!root.querySelector('[aria-label=\"First prompt\"]');"));
  await until('models', () => evaluate("return root.querySelector('[data-select-trigger][aria-label=\"Model\"]')?.textContent.includes('Test model');"));
  await click('[aria-label="First prompt"]');
  await cdp.send('Input.insertText', {text: 'List some earlier points'}, page);
  await click('.agent-app .primary.send-button');
  await until('first answer', () => evaluate("return !!root.querySelector('.final-response') && !root.querySelector('.stop-button');"), 30000);
  await click('.composer textarea');
  await cdp.send('Input.insertText', {text: 'Write a long answer'}, page);
  await click('.composer .send-button');
  const lines = n => until(`${n} streamed lines`, () => evaluate(`return (root.querySelectorAll('.turn')[1]?.querySelectorAll('li').length || 0) >= ${n};`), 60000);
  // Each turn measures the response from the prompt's bottom to the turn's end.
  const generated = () => evaluate("const t=root.querySelectorAll('.turn')[1]; return t.getBoundingClientRect().bottom - t.querySelector('.user-message').getBoundingClientRect().bottom;");
  const visible = () => evaluate("const b=root.querySelector('.more-below'); return !!b && b.getBoundingClientRect().height > 0;");
  await lines(3);
  let m = await metrics();
  assert.ok(m.max - m.top < 60, `follows the start of the answer: ${JSON.stringify(m)}`);
  await screenshot('01-follows-start-of-answer');
  await until('300px of response', async () => await generated() > 500, 60000);
  m = await metrics();
  assert.ok(m.max - m.top > 150, `stopped following: ${JSON.stringify(m)}`);
  assert.ok(m.prompt >= 0, `prompt still in view: ${JSON.stringify(m)}`);
  assert.equal(await visible(), true, 'The "…" control shows while more lies below');
  await screenshot('02-holds-after-300px-with-more-below');
  // Scrolling to the bottom does not re-attach.
  for (let i = 0; i < 30 && (m = await metrics()).max - m.top > 2; i++) {await wheel(800); await wait(50);}
  await wait(1500); m = await metrics();
  assert.ok(m.max - m.top > 60, `does not stick to the bottom: ${JSON.stringify(m)}`);
  await screenshot('03-no-stick-after-reaching-bottom');
  // The "…" control jumps to the bottom once.
  await click('.more-below');
  m = await metrics();
  // A streamed line may land between the click and this measurement.
  assert.ok(m.max - m.top < 60, `jumped to the bottom: ${JSON.stringify(m)}`);
  await screenshot('04-after-clicking-more-below');
  await wait(1500); m = await metrics();
  assert.ok(m.max - m.top > 60, `jumped only once: ${JSON.stringify(m)}`);
  await writeFile(path.join(artifacts, 'finish'), 'ready');
  await until('answer finished', () => evaluate("return !root.querySelector('.stop-button');"), 30000);
  assert.equal(await visible(), false, 'The control hides once the agent is done');
  await screenshot('05-finished');
  console.log('PASS'); console.log(shots.join('\n'));
} catch (e) {await screenshot('failure').catch(()=>{}); console.log(shots.at(-1)); throw e;} finally {
  const kill = setTimeout(() => {if (child.exitCode === null) child.kill('SIGKILL');}, 5000);
  await cdp?.send('Browser.close').catch(() => {}); cdp?.close?.();
  await exited; clearTimeout(kill);
}
