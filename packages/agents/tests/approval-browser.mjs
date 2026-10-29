import assert from 'node:assert/strict';
import {until} from '../../browser/tools/cdp.mjs';
export async function checkApprovals({cdp, shell, evaluate, click, screenshot}) {
  await until('setup', () => evaluate("return !!root.querySelector('[aria-label=\"First prompt\"]');"));
  await until('connected model', () => evaluate("return root.querySelector('[data-select-trigger][aria-label=\"Model\"]')?.textContent.includes('Test model');"));
  await click('[aria-label="First prompt"]');
  await cdp.send('Input.insertText', {text: 'Remove the numbers from all ten cards'}, shell);
  await click('.agent-app .primary');
  const ready = () => evaluate('return !!root.querySelector(".approval-group [data-action=approve], .approval-request input");');
  try {await until('approval request', ready);} catch (error) {console.log(await evaluate('return root.querySelector(".agent-app")?.textContent;')); await screenshot('approval-failure'); throw error;}
  assert.equal(await evaluate('return root.querySelector("[data-action=approve]").disabled;'), false);
  assert.equal(await evaluate('return !!root.querySelector(".conversation footer .approval-group");'), true);
  assert.equal(await evaluate('return !!root.querySelector(".conversation .composer, .transcript .approval-group");'), false);
  assert.equal(await evaluate('return root.querySelector("[data-action=decline]").previousElementSibling?.textContent;'), 'Stop agent');
  await screenshot('approval-pending');
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: 560, height: 740, deviceScaleFactor: 1, mobile: false}, shell);
  await screenshot('approval-pending-narrow');
  assert.equal(await evaluate('const r = root.querySelector("[data-action=approve]").getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;'), true);
  await cdp.send('Emulation.clearDeviceMetricsOverride', {}, shell);
  await click('.work-heading');
  assert.ok(await ready(), 'Approval stays visible when work details collapse');
  const selected = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
  const saved = await cdp.evaluate(shell, `hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(selected)})`);
  await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(selected)})`);
  await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(saved.url)},${JSON.stringify(saved.title)})`);
  await until('approval restored', ready);
  await screenshot('approval-restored');
  await click('[data-action=review]'); await screenshot('approval-details');
  await click('[data-action=decline]');
  await until('denied final', () => evaluate('return root.querySelector(".final-response")?.textContent.includes("Declined");'));
  await until('composer restored', () => evaluate('return !!root.querySelector(".conversation .composer");'));
  await screenshot('approval-denied');
  await click('.work-heading');
  await click('.approval-history summary');
  await until('saved decision', () => evaluate('return root.querySelector(".approval-request input[value=Deny]")?.checked;'));
  await screenshot('approval-decision-history');
  await click('.work-heading');
  const send = async text => {await click('[aria-label="Message agent"]'); await cdp.send('Input.insertText', {text}, shell); await click('.composer .primary'); await until('next approval', ready);};
  // Drafts survive unmounting and failed sends.
  const draft = 'Try the edit again';
  await click('[aria-label="Message agent"]');
  await cdp.send('Input.insertText', {text: draft}, shell);
  const agentId = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
  const webId = await cdp.evaluate(shell, "hydra.database.snapshot().tabs.find(t=>t.url==='about:blank').id");
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(webId)})`);
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(agentId)})`);
  await until('draft restored', () => evaluate(`return root.querySelector('[aria-label="Message agent"]')?.value === ${JSON.stringify(draft)};`));
  await screenshot('conversation-draft-restored');
  await cdp.evaluate(shell, `window.failNextTurn=true; const original=chrome.send; chrome.send=function(name,args) {
    if(name==='hydraAgentRequest') {const request=JSON.parse(args[1]);
      if(request.path.endsWith('/turns') && request.body && window.failNextTurn) {
        window.failNextTurn=false; queueMicrotask(()=>cr.webUIResponse(args[0],true,JSON.stringify({error:'Test send failed'}))); return;
      }
    } return original.apply(this,arguments);
  };`);
  await click('.composer .primary');
  await until('send failed', () => evaluate('return root.querySelector(".error")?.textContent.includes("Test send failed");'));
  assert.equal(await evaluate('return root.querySelector(".composer textarea").value;'), draft);
  await cdp.evaluate(shell, `window.holdNextTurn=true; const send=chrome.send; chrome.send=function(name,args) {
    if(name==='hydraAgentRequest' && window.holdNextTurn) {const request=JSON.parse(args[1]);
      if(request.path.endsWith('/turns') && request.body) {window.holdNextTurn=false; window.releaseTurn=()=>send.call(this,name,args); return;}
    } return send.apply(this,arguments);
  };`);
  await click('.composer .primary');
  await until('send held', () => cdp.evaluate(shell, '!!window.releaseTurn'));
  await evaluate('const input=root.querySelector(".composer textarea"); input.value="Keep this follow-up"; input.dispatchEvent(new Event("input", {bubbles:true, composed:true}));');
  await cdp.evaluate(shell, 'window.releaseTurn()');
  await until('next approval', ready);
  assert.equal(await evaluate('return !!root.querySelector(".conversation footer .approval-request") && !root.querySelector(".conversation .composer");'), true);
  await click('.approval-request input[value="Accept"]'); await click('.approval-request .primary');
  await until('approved final', () => evaluate('return [...root.querySelectorAll(".final-response")].some(e=>e.textContent.includes("Approved"));'));
  await until('new draft survives approval', () => evaluate('return root.querySelector(".composer textarea")?.value === "Keep this follow-up";'));
  await screenshot('approval-draft-preserved');
  await evaluate('const input=root.querySelector(".composer textarea"); input.value=""; input.dispatchEvent(new Event("input", {bubbles:true, composed:true}));');
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(webId)})`);
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(agentId)})`);
  await until('cleared draft stays cleared', () => evaluate('return root.querySelector(".composer textarea")?.value === "";'));
  await screenshot('approval-accepted');
  await send('One more edit');
  await click('[data-action="stop"]');
  await until('cancelled turn', () => evaluate('return root.querySelector(".turn-error")?.textContent.includes("cancelled");'));
  assert.equal(await evaluate('return root.querySelectorAll(".approval-request .primary").length;'), 0);
  await until('sent draft cleared', () => evaluate('return root.querySelector(".composer textarea")?.value === "";'));
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(webId)})`);
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(agentId)})`);
  await until('sent draft remains cleared', () => evaluate('return root.querySelector(".composer textarea")?.value === "";'));
  await screenshot('approval-stopped');
  console.log('PASS: pending approval, one-click single approval, collapse/reopen, deny, approve, resumed turn, and stop');
}
