import assert from 'node:assert/strict';
import {until} from '../../browser/tools/cdp.mjs';
export async function checkBatchApprovals({cdp, shell, evaluate, click, screenshot}) {
  await until('setup model', () => evaluate("return root.querySelector('[data-select-trigger][aria-label=\"Model\"]')?.textContent.includes('Test model');"));
  await click('[aria-label="First prompt"]');
  await cdp.send('Input.insertText', {text: 'Remove numbering from ten cards'}, shell); await click('.agent-app .primary');
  const count = () => evaluate('return Number(root.querySelector(".approval-group")?.dataset.requestCount || 0);');
  const idle = () => evaluate('return root.querySelector(".approval-group")?.getAttribute("aria-busy") === "false";');
  await until('ten requests', async () => await count() === 10);
  assert.equal(await evaluate('return root.querySelectorAll(".approval-row input").length;'), 0);
  assert.equal(await evaluate('return !!root.querySelector("footer .approval-group") && !root.querySelector(".conversation .composer, .transcript .approval-group");'), true);
  await screenshot('batch-ten-pending');
  await click('[data-action=review]'); await click('[data-action=toggle-all]');
  await click('.approval-row:nth-child(1) input'); await click('.approval-row:nth-child(2) input');
  assert.equal(await evaluate('return root.querySelector("[data-action=approve]").textContent;'), 'Approve 2 selected');
  await evaluate('root.querySelector(".approval-group").scrollIntoView({block:"center"});');
  await screenshot('batch-two-selected');
  await click('[data-action=approve]');
  await until('two approved and late request pending', async () => await count() === 9 && await idle());
  assert.equal(await evaluate('return root.querySelectorAll(".approval-row input:checked").length;'), 0);
  await screenshot('batch-remaining-with-late-request');
  await click('[data-action=review]'); await click('[data-action=toggle-all]');
  await click('.approval-row input'); await click('[data-action=decline]');
  await until('one denied', async () => await count() === 8 && await idle());
  // A transport failure for one request must not silently approve it or block the others.
  await cdp.evaluate(shell, `window.batchFailed=false; const previous=chrome.send; chrome.send=function(name,args) {
    if(name==='hydraAgentRequest') {const request=JSON.parse(args[1]);
      if(request.path.includes('/approvals/') && !window.batchFailed) {window.batchFailed=true; queueMicrotask(()=>cr.webUIResponse(args[0],true,JSON.stringify({error:'Test connection interrupted. Retry this request.'})));return;}
    } return previous.apply(this,arguments);
  };`);
  await click('[data-action=approve]');
  await until('partial failure retained', async () => await count() === 1 && await idle());
  assert.match(await evaluate('return root.querySelector(".approval-group").textContent;'), /connection interrupted/);
  await screenshot('batch-partial-failure');
  await click('[data-action=approve]');
  await until('batch completed', () => evaluate('return root.querySelector(".final-response")?.textContent.includes("10 approved, 1 denied");'));
  await until('composer restored', () => evaluate('return !!root.querySelector(".conversation .composer");'));
  await screenshot('batch-completed');
  console.log('PASS: ten simultaneous requests, explicit selection, late arrival excluded, deny selected, approve all, partial failure/retry');
}
