import assert from 'node:assert/strict';
import {until} from './cdp.mjs';

export async function checkFullscreen({cdp, shell, root, selector, screenshot, whileFullscreen}) {
  const evaluate = code => cdp.evaluate(shell, code);
  const card = `${root}.querySelector(${JSON.stringify(selector)})`;
  const state = () => evaluate(`(() => {const c=${card}, r=c.getBoundingClientRect();return {geometry:c.getAttribute('style'),transform:${root}.querySelector('.wb-world').style.transform,rect:{x:r.x,y:r.y,width:r.width,height:r.height}};})()`);
  await evaluate(`${root}.querySelector('[aria-label="Zoom out"]').click()`);
  const before = await state();
  await evaluate(`window.fullscreenContent = ${card}.querySelector('.wb-card-content'); ${card}.querySelector('[aria-label="Fullscreen pane"]').click()`);
  await until('fullscreen is inset within whiteboard', () => evaluate(`(() => {const r=${card}.getBoundingClientRect(), b=${root}.querySelector('.wb').getBoundingClientRect();return b.x>0 && Math.abs(r.x-b.x-24)<1 && Math.abs(r.y-b.y-24)<1 && Math.abs(r.width-b.width+48)<1 && Math.abs(r.height-b.height+48)<1;})()`));
  assert.equal(await evaluate(`${card}.querySelector('.wb-card-content') === window.fullscreenContent`), true);
  assert.equal(await evaluate(`(() => {const c=${card}, r=c.getBoundingClientRect(), button=c.querySelector('[aria-label="Close fullscreen"]'), close=button.getBoundingClientRect(), overlay=${root}.querySelector('.wb-fullscreen-overlay'), b=${root}.querySelector('.wb').getBoundingClientRect(), o=overlay.getBoundingClientRect();return button.textContent==='Close' && close.top>=r.top && close.right<=r.right && (() => {const icon=button.querySelector('svg').getBoundingClientRect(), text=button.querySelector('span').getBoundingClientRect();return Math.abs(icon.y+icon.height/2-text.y-text.height/2)<1;})() && Math.abs(o.x-b.x)<1 && Math.abs(o.width-b.width)<1 && overlay.matches(':popover-open');})()`), true);
  assert.equal(await evaluate(`(() => {const title=${root}.querySelector('.shell-titlebar'), pane=${card}, overlay=${root}.querySelector('.wb-fullscreen-overlay');return getComputedStyle(title).getPropertyValue('-webkit-app-region')==='drag' && ${root}.elementFromPoint(160,20)===title && [pane,overlay].every(node=>getComputedStyle(node,'::backdrop').display==='none');})()`), true, 'Fullscreen leaves the traffic-light titlebar drag region exposed, with no viewport-sized backdrop boxes');
  await screenshot('pane-fullscreen');
  if (whileFullscreen) {
    // Card updates (e.g. a saved page URL) must not re-stack the dimming overlay above the pane.
    await whileFullscreen();
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    assert.equal(await evaluate(`(() => {const c=${card}, r=c.getBoundingClientRect(), hit=${root}.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return ${root}.querySelectorAll('.wb-fullscreen-overlay').length===1 && c.contains(hit) && c.matches(':popover-open');})()`), true,
      'Fullscreen pane stays above its single overlay after the card updates');
    await screenshot('pane-fullscreen-updated');
  }
  const p =await evaluate(`(() => {const r=${card}.querySelector('[aria-label="Close fullscreen"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type,button:'left',clickCount:1,...p}, shell);
  await until('fullscreen closed', () => evaluate(`!${card}.matches(':popover-open')`));
  assert.deepEqual(await state(), before);
  assert.equal(await evaluate(`!!${root}.querySelector('.wb-fullscreen-overlay')`), false);
  assert.equal(await evaluate(`${root}.activeElement === ${card}.querySelector('[aria-label="Fullscreen pane"]')`), true);
  assert.equal(await evaluate(`${card}.querySelector('.wb-card-content') === window.fullscreenContent`), true);
  await screenshot('pane-restored');
  // Use real double clicks on the drag area, avoiding controls and editable content.
  const drag = await evaluate(`(() => {const r=${card}.querySelector('.wb-browser-drag,.wb-card-top').getBoundingClientRect();return {x:r.x+5,y:r.y+r.height/2};})()`);
  for (const clickCount of [1,2]) for (const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'left',clickCount,...drag},shell);
  await until('card centered', () => evaluate(`(() => {const r=${card}.getBoundingClientRect(), v=${root}.querySelector('.wb-viewport').getBoundingClientRect();return Math.abs(r.x+r.width/2-v.x-v.width/2)<1 && Math.abs(r.y+r.height/2-v.y-v.height/2)<1;})()`));
  await screenshot('pane-centered');
  await evaluate(`${root}.querySelector('[aria-label="Reset view"]').click()`);
  const outside = await evaluate(`(() => {const r=${root}.querySelector('[aria-label="Whiteboard title"]').getBoundingClientRect();return {x:r.x+5,y:r.y+5};})()`);
  for (const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...outside},shell);
}
