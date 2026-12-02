import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/whiteboard-files-'));
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
const log = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
let child, exited, cdp, shell;
const screenshots = [];
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl', '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain',
    '--enable-logging=stderr', '--window-size=1660,1000', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
  let error; child.on('error', value => {error = value;}); exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
  const active = await until('debugging port', async () => {if (error) throw error; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n'); cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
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
const previews = async () => (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type === 'iframe' && t.url.startsWith('chrome-untrusted://hydra-whiteboard-preview'));
// The attachment widget's frame loads the files bootstrap; other code cards carry their HTML.
const isWidget = t => decodeURIComponent(t.url).includes('hydra-widget-files');
async function frame() {
  const target = await until('widget target', async () => (await previews()).find(isWidget));
  return cdp.attach(target.targetId);
}
try {
  await start();
  const fixture = await evaluate(`(async () => {
    const boardId = crypto.randomUUID(); await hydra.whiteboards.client.dispatch('change',{type:'create',id:boardId});
    await hydra.whiteboards.client.dispatch('change',{type:'rename',id:boardId,title:'Original-quality image files'});
    const canvas=document.createElement('canvas'); canvas.width=1200; canvas.height=800; const ctx=canvas.getContext('2d');
    const gradient=ctx.createLinearGradient(0,0,1200,800);gradient.addColorStop(0,'#125c67');gradient.addColorStop(1,'#f4bb67');ctx.fillStyle=gradient;ctx.fillRect(0,0,1200,800);
    ctx.fillStyle='#fff';ctx.font='bold 80px sans-serif';ctx.fillText('1200 × 800',90,180);ctx.font='40px sans-serif';ctx.fillText('Original file · no resizing',90,250);
    for(let x=80;x<1120;x+=8){ctx.fillStyle=x%16?'#fff':'#163a41';ctx.fillRect(x,350,4,300);}
    const original=canvas.toDataURL('image/png'), images=[];
    for(let i=0;i<20;i++) images.push(await hydra.whiteboards.uploadFile(boardId,'image-'+i+'.png',original.split(',')[1]));
    const upload=(name,text)=>hydra.whiteboards.uploadFile(boardId,name,btoa(unescape(encodeURIComponent(text))));
    const css=await upload('gallery.css','body{margin:0;background:#f5f2e9;color:#163a41;font:16px system-ui;padding:24px}h1{margin:0 0 8px;font-size:26px}#status{margin:0 0 20px}.grid{display:grid;grid-template-columns:repeat(5,1fr);gap:12px}figure{margin:0;background:white;border-radius:8px;overflow:hidden}img{width:100%;display:block}figcaption{padding:8px;font-size:12px}#background{height:30px;background-image:url(../images/0.png)}');
    const js=await upload('gallery.js','fetch("data/meals.json").then(r=>r.json()).then(data=>{document.querySelector("#status").textContent=data.count+" original files · CSS + JS + JSON attached";document.body.dataset.ready="true";});');
    const json=await upload('meals.json','{"count":20}');
    const files=images.map((asset,i)=>({path:'images/'+i+'.png',assetId:asset.id}));
    files.push({path:'styles/gallery.css',assetId:css.id},{path:'scripts/gallery.js',assetId:js.id},{path:'data/meals.json',assetId:json.id});
    const content='<link rel="stylesheet" href="styles/gallery.css"><h1>Full-quality image gallery</h1><p id="status">Loading data…</p><div class="grid">'+images.map((_,i)=>'<figure><img src="images/'+i+'.png"><figcaption>Image '+(i+1)+' · 1200 × 800</figcaption></figure>').join('')+'</div><div id="background"></div><script src="scripts/gallery.js"></script>';
    const widgetId=crypto.randomUUID(),imageId=crypto.randomUUID();
    await hydra.whiteboards.client.dispatch('change',{type:'putCard',id:boardId,card:{id:widgetId,kind:'code',content,files,x:30,y:90,width:920,height:730}});
    await hydra.whiteboards.client.dispatch('change',{type:'putCard',id:boardId,card:{id:imageId,kind:'image',content:'Same original file, reused directly',assetId:images[0].id,x:980,y:90,width:360,height:300}});
    await hydra.workspaces.createTab('hydra-whiteboard://'+boardId);
    return {boardId,widgetId,imageId,assetId:images[0].id,original,content};
  })()`);
  assert.ok(fixture.content.length < 5000); assert.ok(!fixture.content.includes('base64'));
  let widget = await frame();
  await until('widget files loaded', () => cdp.evaluate(widget, "document.body.dataset.ready === 'true'"));
  const dimensions = await cdp.evaluate(widget, 'Promise.all([...document.images].map(async img=>{await img.decode();return [img.naturalWidth,img.naturalHeight]}))');
  assert.deepEqual(dimensions, Array.from({length: 20}, () => [1200,800]));
  assert.equal(await cdp.evaluate(widget, 'document.images[0].src'), fixture.original);
  assert.equal(await cdp.evaluate(widget, "getComputedStyle(document.querySelector('#background')).backgroundImage.startsWith('url(\"data:image/png;base64,')"), true);
  assert.equal(await cdp.evaluate(widget, "fetch('https://example.com/secret').then(()=>false,()=>true)"), true);
  assert.equal(await cdp.evaluate(widget, "fetch('data/other-board.json').then(()=>false,()=>true)"), true);
  assert.equal(await cdp.evaluate(widget, "(()=>{try{return !!parent.document.body}catch{return false}})()"), false);
  await until('direct image', () => evaluate(`${root}.querySelector('.wb-card-image')?.naturalWidth === 1200`));
  await cdp.evaluate(widget, `(()=>{const img=document.createElement('img');img.id='dynamic';img.src='images/1.png';img.style.display='none';document.body.append(img)})()`);
  await until('dynamic relative image', () => cdp.evaluate(widget, "document.querySelector('#dynamic')?.naturalWidth === 1200"));
  await shot('01-twenty-files-and-direct-image');
  const point = await evaluate(`(()=>{const r=${root}.querySelector('[data-card-id="${fixture.imageId}"] [aria-label="Expand image"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  for (const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...point},shell);
  await until('expanded original', () => evaluate(`${root}.querySelector('.wb-image-viewer img')?.naturalWidth === 1200`));
  await shot('02-expanded-original');
  await evaluate(`${root}.querySelector('[aria-label="Close expanded image"]').click()`);
  await evaluate(`(async()=>{const file=await hydra.whiteboards.uploadFile(${JSON.stringify(fixture.boardId)},'new.json',btoa('{"count":21}'));const card=hydra.whiteboards.snapshot().find(b=>b.id===${JSON.stringify(fixture.boardId)}).cards.find(c=>c.id===${JSON.stringify(fixture.widgetId)});await hydra.whiteboards.client.dispatch('change',{type:'patchCard',id:${JSON.stringify(fixture.boardId)},cardId:card.id,patch:{files:card.files.map(f=>f.path==='data/meals.json'?{...f,assetId:file.id}:f)}});})()`);
  widget = await frame();
  await until('replacement visible', async () => {try {return await cdp.evaluate(widget, "document.querySelector('#status')?.textContent.startsWith('21 original')");} catch {widget = await frame(); return false;}});
  await shot('03-replaced-attachment');
  // A code card may replace itself on its own host, but cannot navigate onto the networked hydra-app host.
  const probeId = crypto.randomUUID();
  await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'putCard',id:${JSON.stringify(fixture.boardId)},card:{id:${JSON.stringify(probeId)},kind:'code',content:'<p>navigation probe</p>',x:980,y:420,width:360,height:200}})`);
  const probeFrame = marker => until(marker, async () => (await previews()).find(t => decodeURIComponent(t.url).includes(marker)));
  let probe = await cdp.attach((await probeFrame('navigation probe')).targetId);
  const navigate = url => cdp.evaluate(probe, `setTimeout(() => {location.href = ${JSON.stringify(url)};}); true`);
  await navigate('chrome-untrusted://hydra-whiteboard-preview/?' + encodeURIComponent('<p>same-host navigation</p>'));
  probe = await cdp.attach((await probeFrame('same-host navigation')).targetId);
  await until('same-host document', () => cdp.evaluate(probe, "document.body?.innerText.includes('same-host navigation') ?? false"));
  await navigate('chrome-untrusted://hydra-app/?' + encodeURIComponent('<p>escaped to hydra-app</p>'));
  // A blocked navigation commits an error page that keeps the attempted URL, so check the document itself.
  const attempted = await until('hydra-app navigation settled', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => decodeURIComponent(t.url).includes('escaped to hydra-app')));
  const landed = await cdp.attach(attempted.targetId);
  const href = await until('settled document', () => cdp.evaluate(landed, "document.readyState === 'complete' && location.href"));
  assert.ok(!href.startsWith('chrome-untrusted://hydra-app/'), 'code card navigated onto hydra-app: ' + href);
  assert.equal(await cdp.evaluate(landed, "document.body?.innerText.includes('escaped to hydra-app') ?? false"), false);
  await shot('04-blocked-hydra-app-navigation');
  // A reloaded widget frame is treated as navigated away and never receives the attachments again.
  await cdp.evaluate(widget, 'setTimeout(() => location.reload()); true');
  const navigatedAway = `${root}.querySelector('[data-card-id="${fixture.widgetId}"] [role=alert]')?.textContent.includes('navigated away')`;
  await until('reloaded widget navigated away', () => evaluate(navigatedAway));
  await until('reloaded widget frame removed', async () => !(await previews()).some(isWidget));
  await shot('05-widget-navigated-away');
  await stop(); await start();
  await evaluate(`hydra.workspaces.createTab('hydra-whiteboard://${fixture.boardId}')`);
  widget = await frame();
  await until('files survive restart', () => cdp.evaluate(widget, "document.body.dataset.ready === 'true' && document.images[0]?.naturalWidth === 1200"));
  assert.equal(await evaluate(`hydra.whiteboards.readFile('${fixture.boardId}','${fixture.assetId}')`), fixture.original);
  await shot('06-restored-files');
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({passed:true,screenshots,checks:['20 original-resolution images','dynamic relative image','CSS relative image','attached script and JSON fetch','blocked external and missing-file reads','sandbox parent isolation','direct image and expanded viewer','atomic manifest replacement','restart and byte equality','same-host navigation allowed','hydra-app navigation blocked','reloaded widget not re-sent files']},null,2));
  console.log('PASS: image files and widget attachments', artifacts);
} catch (error) {await shot('failure').catch(()=>{}); throw error;}
finally {await stop(); log.end(); events.end(); console.log('Screenshots:', screenshots);}
