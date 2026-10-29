import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import './ui.mjs';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'whiteboard-selection-'));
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
  child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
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
async function click(selector) {
  const p = await point(selector);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...p}, shell);
}
async function fill(selector, text) {
  await click(selector);
  await cdp.evaluate(shell, `${element(selector)}.select()`);
  await cdp.send('Input.insertText', {text}, shell);
}
async function drag(selector, dx, dy, cancel = false, hovering) {
  const p = await point(selector);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...p}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, x: p.x + dx, y: p.y + dy}, shell);
  await hovering?.({x: p.x + dx, y: p.y + dy});
  if (cancel) await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, x: p.x + dx, y: p.y + dy}, shell);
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
async function viewportState() {
  return cdp.evaluate(shell, `(() => {
    const card=${element('.wb-card')}, r=card?.getBoundingClientRect();
    return {transform:${element('.wb-world')}.style.transform, zoom:${element('[aria-label="Reset view"]')}.textContent,
      card:r ? {x:r.x,y:r.y,width:r.width,height:r.height} : null};
  })()`);
}
async function key(key, code, windowsVirtualKeyCode, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code, windowsVirtualKeyCode, modifiers}, shell);
}
async function marquee(start, end, modifiers = 0, cancel = false) {
  const offset = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect(); const m=new DOMMatrix(getComputedStyle(${element('.wb-world')}).transform); return {x:r.x+m.e,y:r.y+m.f,zoom:m.a};})()`);
  const point = p => ({x:offset.x+p.x*offset.zoom,y:offset.y+p.y*offset.zoom});
  await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed', button:'left', clickCount:1, modifiers, ...point(start)}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', button:'left', buttons:1, modifiers, ...point(end)}, shell);
  if (cancel) await key('Escape', 'Escape', 27);
  else await screenshot('selection-rectangle');
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased', button:'left', clickCount:1, modifiers, ...point(end)}, shell);
}
const selectedCount = () => cdp.evaluate(shell, `${root}.querySelectorAll('.wb-selected').length`);
try {
  await start();
  await cdp.evaluate(shell, `${element('.new-tab')}.click()`);
  await until('whiteboard launcher option', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('.launcher-result')].some(row => row.querySelector('strong')?.textContent === 'New whiteboard')`));
  await cdp.evaluate(shell, `[...${root}.querySelectorAll('.launcher-result')].find(row => row.querySelector('strong')?.textContent === 'New whiteboard').click()`);
  await until('whiteboard', () => cdp.evaluate(shell, `!!${element('.wb')}`));
  const id = (await board()).id;
  const boardTab = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
  await cdp.evaluate(shell, `(async () => {
    const id=${JSON.stringify(id)};
    for (const [x,y,content] of [[120,160,'# Research\\nGather customer feedback'],[420,160,'# Design\\nExplore the next iteration'],[780,420,'# Later\\nIndependent card']])
      await hydra.whiteboards.client.dispatch('change', {type:'putCard', id, card:{id:crypto.randomUUID(),kind:'markdown',x,y,width:240,height:180,content}});
  })()`);
  await until('three cards', () => cdp.evaluate(shell, `${root}.querySelectorAll('.wb-card').length === 3`));
  const initial = (await board()).cards;
  const selector = index => `[data-card-id="${initial[index].id}"]`;
  await check('marquee selects intersecting cards in reverse at zoom without panning; Escape restores selection', async () => {
    await click('[aria-label="Zoom in"]');
    const transform = (await viewportState()).transform;
    await marquee({x:690,y:370},{x:110,y:130});
    assert.equal(await selectedCount(), 2);
    assert.equal((await viewportState()).transform, transform);
    await marquee({x:760,y:400},{x:1050,y:630},0,true);
    assert.equal(await selectedCount(), 2);
    await screenshot('selected-cards');
  });
  await check('dragging selection moves every selected card and cancellation saves nothing', async () => {
    await drag(selector(0)+' .wb-card-top',24,12); await saved();
    await until('bulk move', async () => (await board()).cards[0].x === 140);
    assert.equal((await board()).cards[1].x,440);
    assert.deepEqual((await board()).cards[2],initial[2]);
    const before = await board();
    await drag(selector(1)+' .wb-card-top',50,30,true); await saved();
    assert.deepEqual(await board(),before);
    await click('[aria-label="Reset view"]');
  });
  await check('Command-G groups selection and title editing preserves cards', async () => {
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`);
    await key('g','KeyG',71,4);
    await until('group saved', async () => (await board()).groups?.length === 1);
    assert.deepEqual((await board()).groups[0].cardIds.sort(), initial.slice(0,2).map(card=>card.id).sort());
    await fill('[aria-label="Group title"]','Product planning');
    await key('g','KeyG',71,4);
    await key('Delete','Delete',46);
    assert.equal((await board()).cards.length,3);
    await click('.wb-group-handle'); await saved();
    assert.equal((await board()).groups[0].title,'Product planning');
    await screenshot('named-group');
  });
  await check('double-click group centers its frame without changing members', async () => {
    const before = await board();
    const p = await point('.wb-group-handle');
    for (const clickCount of [1,2]) for (const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type,button:'left',clickCount,...p},shell);
    await until('group centered', () => cdp.evaluate(shell, `(() => {const r=${element('.wb-group')}.getBoundingClientRect(), v=${element('.wb-viewport')}.getBoundingClientRect();return Math.abs(r.x+r.width/2-v.x-v.width/2)<1 && Math.abs(r.y+r.height/2-v.y-v.height/2)<1 && r.width<=v.width && r.height<=v.height;})()`));
    assert.deepEqual((await board()).cards, before.cards);
    await screenshot('group-centered');
    await click('[aria-label="Reset view"]');
  });
  await check('canvas click clears multi-selection without a focus ring; group outlines distinguish selection', async () => {
    for (const theme of ['light', 'dark']) {
      await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: theme}]}, shell);
      await click('.wb-group-handle');
      assert.equal(await selectedCount(), 0);
      assert.equal(await cdp.evaluate(shell, `${root}.querySelectorAll('.wb-group-selected').length`), 1);
      const selected = await cdp.evaluate(shell, `getComputedStyle(${element('.wb-group')}).outlineStyle`);
      assert.equal(selected, 'solid');
      await screenshot(`group-selected-${theme}`);
      const p = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect(); return {x:r.x+40,y:r.y+100};})()`);
      for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'left', clickCount:1, ...p}, shell);
      assert.equal(await selectedCount(), 0);
      const state = await cdp.evaluate(shell, `(() => {
        const viewport=${element('.wb-viewport')}, group=getComputedStyle(${element('.wb-group')});
        return {focused:${root}.activeElement === viewport, outline:getComputedStyle(viewport).outlineStyle,
          groupOutline:group.outlineStyle, groupBorder:group.borderTopWidth};
      })()`);
      assert.deepEqual(state, {focused:true, outline:'none', groupOutline:'none', groupBorder:'1px'});
      await screenshot(`group-unselected-${theme}`);
    }
  });
  await check('group title uses a text-sized focus underline and delete icon is centered', async () => {
    for (const theme of ['light', 'dark']) {
      await cdp.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme',value:theme}]}, shell);
      await until('theme applied', () => cdp.evaluate(shell, `document.querySelector('webui-browser-app').dataset.theme === '${theme}'`));
      await fill('[aria-label="Group title"]', 'Plan');
      const shortWidth = await cdp.evaluate(shell, `${element('[aria-label="Group title"]')}.getBoundingClientRect().width`);
      await fill('[aria-label="Group title"]', 'Product planning');
      const state = await cdp.evaluate(shell, `(() => {
        const input=${element('[aria-label="Group title"]')}, style=getComputedStyle(input);
        const button=${element('.wb-group-delete')}.getBoundingClientRect(), icon=${element('.wb-group-delete svg')}.getBoundingClientRect();
        return {width:input.getBoundingClientRect().width, outline:style.outlineStyle, border:style.borderBottomWidth,
          borderColor:style.borderBottomColor, dx:Math.abs(button.x+button.width/2-icon.x-icon.width/2), dy:Math.abs(button.y+button.height/2-icon.y-icon.height/2)};
      })()`);
      assert.ok(state.width > shortWidth + 40);
      assert.equal(state.outline, 'none');
      assert.equal(state.border, '1px');
      assert.notEqual(state.borderColor, 'rgba(0, 0, 0, 0)');
      assert.ok(state.dx < 1 && state.dy < 1);
      await screenshot(`group-title-editing-${theme}`);
      await click('.wb-group-handle'); await saved();
    }
    await key('Escape','Escape',27);
    await click(selector(0)+' .wb-card-top');
    assert.equal(await selectedCount(), 1);
    assert.equal(await cdp.evaluate(shell, `!!${element('.wb-group-selected')}`), false);
    await key('Escape','Escape',27);
  });
  await check('clicking a member replaces group selection with just that card', async () => {
    const assertCardOnly = async () => {
      assert.equal(await selectedCount(), 1);
      assert.equal(await cdp.evaluate(shell, `${element('.wb-selected')}.dataset.cardId`), initial[0].id);
      assert.equal(await cdp.evaluate(shell, `!!${element('.wb-group-selected')}`), false);
      assert.equal(await cdp.evaluate(shell, `${element('.wb-toolbar-end > .wb-status')}.textContent`), '1 selected');
    };
    for (const theme of ['light', 'dark']) {
      await cdp.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme',value:theme}]}, shell);
      await until('theme applied', () => cdp.evaluate(shell, `document.querySelector('webui-browser-app').dataset.theme === '${theme}'`));
      await click('.wb-group-handle');
      assert.equal(await cdp.evaluate(shell, `!!${element('.wb-group-selected')}`), true);
      await click(selector(0)+' .wb-card-top');
      await assertCardOnly();
      await screenshot(`card-selected-after-group-${theme}`);
    }
    const before = await board();
    await click('.wb-group-handle');
    await drag(selector(0)+' .wb-card-top',24,12,true, assertCardOnly);
    await saved();
    assert.deepEqual(await board(), before);
    await key('Escape','Escape',27);
  });
  await check('group drag moves members; individual movement and resize update frame', async () => {
    const before = await board();
    await drag('.wb-group-handle',40,25,false, async () => {
      assert.equal(await selectedCount(), 0);
      assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element('.wb-group-selected')}).outlineStyle`), 'solid');
      await screenshot('dragging-selected-group');
    }); await saved();
    await until('group moved',async ()=>(await board()).cards[0].x===before.cards[0].x+40);
    assert.equal((await board()).cards[1].y,before.cards[1].y+25);
    await key('Escape','Escape',27);
    const oldWidth=await cdp.evaluate(shell, `${element('.wb-group')}.getBoundingClientRect().width`);
    await drag(selector(1)+' .wb-card-top',80,20); await saved();
    assert.equal((await board()).cards[0].x,before.cards[0].x+40);
    assert.equal(await cdp.evaluate(shell, `${element('.wb-group')}.getBoundingClientRect().width`),oldWidth+80);
    await drag(selector(1)+' .wb-resize',40,60); await saved();
    assert.equal(await cdp.evaluate(shell, `${element('.wb-group')}.getBoundingClientRect().width`),oldWidth+120);
    await screenshot('resized-group');
  });
  await check('group survives restart; wheel still pans; ungroup preserves members', async () => {
    const before=await board(); await stop(); await start();
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
    await until('restored whiteboard',()=>cdp.evaluate(shell, `!!${element('.wb-group')}`));
    assert.deepEqual(await board(),before);
    const transform=(await viewportState()).transform;
    const p=await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect();return {x:r.x+40,y:r.y+100};})()`);
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseWheel',modifiers:4,deltaX:20,deltaY:30,...p},shell);
    await until('wheel pans',async ()=>(await viewportState()).transform!==transform);
    await click('[aria-label="Reset view"]');
    await click('.wb-group-handle');
    await key('g','KeyG',71,12);
    assert.equal(await cdp.evaluate(shell, `!!${element('dialog[open]')}`), false);
    await until('ungrouped',async ()=>(await board()).groups.length===0);
    assert.equal((await board()).cards.length,3);
  });
  await check('Shift extends selection; Command-G and Delete apply to all selected cards', async () => {
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await key('Escape','Escape',27);
    await marquee({x:150,y:170},{x:430,y:390});
    assert.equal(await selectedCount(),1);
    await marquee({x:540,y:190},{x:890,y:470},8);
    assert.equal(await selectedCount(),3);
    await key('g','KeyG',71,4);
    await until('regrouped',async ()=>(await board()).groups.length===1);
    await key('Delete','Delete',46);
    await until('deleted selection',async ()=>(await board()).cards.length===0);
    assert.deepEqual((await board()).groups,[]);
    await screenshot('deleted-selection');
  });
  await check('group dialog, card menu and drop membership', async () => {
    await cdp.evaluate(shell, `(async () => {
      const id=${JSON.stringify(id)};
      for (const [x,y,width,height,content] of [[100,100,200,100,'# First'],[520,440,200,100,'# Second'],[820,150,160,100,'# Incoming']])
        await hydra.whiteboards.client.dispatch('change', {type:'putCard',id,card:{id:crypto.randomUUID(),kind:'markdown',x,y,width,height,content}});
      const cards=hydra.whiteboards.snapshot().find(b=>b.id===id).cards;
      await hydra.whiteboards.client.dispatch('change', {type:'putGroup',id,group:{id:crypto.randomUUID(),title:'Planning',cardIds:cards.slice(0,2).map(c=>c.id)}});
    })()`);
    await until('fixture group',()=>cdp.evaluate(shell, `!!${element('.wb-group')}`));
    const incoming=(await board()).cards[2].id;
    const incomingSelector=`[data-card-id="${incoming}"]`;
    const button = async text => {
      const selector=await cdp.evaluate(shell, `(() => {const buttons=[...${root}.querySelectorAll('button')];const b=buttons.find(b=>b.textContent===${JSON.stringify(text)});if(!b)throw Error('Missing button');b.dataset.testAction='active';return '[data-test-action="active"]';})()`);
      await click(selector);
      await cdp.evaluate(shell, `${root}.querySelectorAll('[data-test-action]').forEach(b=>delete b.dataset.testAction)`);
    };
    const rightClick=async selector=>{
      const p=await point(selector);
      for(const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'right',clickCount:1,...p},shell);
      await until('card menu',()=>cdp.evaluate(shell, `!!${element('[aria-label="Card options"]')}`));
    };
    assert.equal(await cdp.evaluate(shell, `[...${root}.querySelectorAll('.wb-toolbar button')].some(b=>['Group selection','Delete selection'].includes(b.textContent))`),false);
    await click('[aria-label="Delete group"]');
    await until('delete dialog',()=>cdp.evaluate(shell, `${element('.wb-group-dialog')}.open`));
    await screenshot('group-delete-dialog');
    const before=await board();
    await key('Escape','Escape',27);
    assert.deepEqual(await board(),before);
    await click('[aria-label="Delete group"]'); await button('Remove group, keep items');
    await until('removed frame',async()=>(await board()).groups.length===0);
    assert.deepEqual((await board()).cards,before.cards);
    await cdp.evaluate(shell, `hydra.whiteboards.client.dispatch('change',${JSON.stringify({type:'putGroup',id,group:before.groups[0]})})`);
    await key('Escape','Escape',27);
    await click('[aria-label="Zoom out"]');
    await drag(incomingSelector+' .wb-card-top',-60,120); await saved();
    assert.equal((await board()).groups[0].cardIds.length,2);
    const highlighted = () => cdp.evaluate(shell, `!!${element('.wb-group-drop-target')}`);
    const waitForHighlight = async () => {
      assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element('[aria-label="Dragging card or canvas"]')}).outlineStyle`), 'none');
      assert.equal(await highlighted(), false);
      await until('delayed group drop highlight', highlighted);
      assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element('.wb-group-drop-target')}).outlineStyle`), 'dashed');
    };
    await drag(incomingSelector+' .wb-card-top',-120,0,true, waitForHighlight); await saved();
    assert.equal((await board()).groups[0].cardIds.length,2);
    assert.equal(await highlighted(), false);
    const oldFrame = await cdp.evaluate(shell, `${element('.wb-group')}.getBoundingClientRect().right`);
    await drag(incomingSelector+' .wb-card-top',-120,0,false, async p => {
      await waitForHighlight();
      for (const theme of ['light', 'dark']) {
        await cdp.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme',value:theme}]}, shell);
        await until('theme applied', () => cdp.evaluate(shell, `document.querySelector('webui-browser-app').dataset.theme === '${theme}'`));
        await screenshot(`group-drop-target-${theme}`);
      }
      await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,x:p.x+400,y:p.y}, shell);
      assert.equal(await highlighted(), false);
      await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,...p}, shell);
      await waitForHighlight();
    }); await saved();
    await until('joined group',async()=>(await board()).groups[0].cardIds.includes(incoming));
    assert.equal(await highlighted(), false);
    assert.ok(await cdp.evaluate(shell, `${element('.wb-group')}.getBoundingClientRect().right`) > oldFrame);
    await screenshot('group-expanded-after-drop');
    await click('[aria-label="Reset view"]');
    await screenshot('card-added-to-group');
    const joined=await board();
    await drag('.wb-group-handle',24,12); await saved();
    assert.equal((await board()).cards[2].x,joined.cards[2].x+24);
    await key('Escape','Escape',27);
    await drag(incomingSelector+' .wb-card-top',-12,0); await saved();
    assert.equal((await board()).cards[0].x,joined.cards[0].x+24);
    await rightClick(incomingSelector+' .wb-card-top');
    await screenshot('card-context-menu');
    const grouped=await board(); await button('Remove from group'); await saved();
    await until('detached',async()=>!(await board()).groups[0].cardIds.includes(incoming));
    assert.deepEqual((await board()).cards,grouped.cards);
    await rightClick(incomingSelector+' .wb-card-top');
    assert.equal(await cdp.evaluate(shell, `[...${root}.querySelectorAll('[aria-label="Card options"] button')].some(b=>b.textContent==='Remove from group')`),false);
    await button('Delete card');
    await until('card deleted',async()=>(await board()).cards.length===2);
    await click('[aria-label="Delete group"]'); await button('Delete group and items');
    await until('group and cards deleted',async()=>(await board()).cards.length===0 && (await board()).groups.length===0);
  });
} catch (error) {
  await screenshot('failure').catch(()=>{}); throw error;
} finally {
  await stop(); browserLog.end(); events.end(); console.log('Artifacts:',artifacts);
}
