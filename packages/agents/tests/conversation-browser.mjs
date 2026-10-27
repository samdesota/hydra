import assert from 'node:assert/strict';
import {until} from '../../browser/tools/cdp.mjs';

export const markdownTable = '| Feature | Status | Detail |\n| :--- | :---: | ---: |\n| **Tables** | Ready | `inline code` |\n| **Bold** | Ready | [Guide](https://example.com/guide) |';

export const finalResponse = 'The conversation loads **turn summaries first**. Thinking and tool activity stay in the work group, and each tool’s output opens separately.\n\nThis session runs in a browser-managed worker.\n\n```js\nconsole.log("Hello from Hydra");\n```\n\n- Select text across paragraphs.\n- Copy the original Markdown.\n\n[Read the guide](https://example.com/guide)\n\n' + markdownTable;

export async function checkSelection({cdp, shell, evaluate, screenshot}, selector, name) {
  const points = await evaluate(`
    const element = root.querySelector(${JSON.stringify(selector)});
    element.scrollIntoView({block: 'center'});
    root.getSelection().removeAllRanges();
    const node = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    const start = node.textContent.search(/[^\\s][^\\n]{11}/);
    range.setStart(node, Math.max(0, start)); range.setEnd(node, Math.min(Math.max(0, start) + 12, node.length));
    const rect = range.getBoundingClientRect();
    return {x: rect.x + 1, y: rect.y + rect.height / 2, end: rect.right - 1};
  `);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: points.x, y: points.y}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, x: points.x, y: points.y}, shell);
  for (let step = 1; step <= 8; step++) await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved', button: 'left', buttons: 1, x: points.x + (points.end - points.x) * step / 8, y: points.y,
  }, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, x: points.end, y: points.y}, shell);
  const selected = await evaluate('return root.getSelection().toString();');
  assert.ok(selected.length >= 8, `${selector} should allow drag selection; got ${JSON.stringify(selected)}`);
  await screenshot(name);
}

export async function checkResponses(context) {
  const {cdp, shell, evaluate, screenshot, click} = context;
  await checkMarkdownTable(evaluate);
  await evaluate("root.querySelector('.final-response table').scrollIntoView({block: 'center'});");
  await screenshot('markdown-table');
  await checkSelection(context, '.user-message', 'user-selection');
  await checkSelection(context, '.thinking .markdown p', 'thinking-selection');
  await checkSelection(context, '.work-timeline .agent-response .markdown p', 'commentary-selection');
  await checkSelection(context, '.tool-output pre', 'tool-selection');
  await click('.work-heading');
  await checkSelection(context, '.final-response pre code', 'code-selection');
  await evaluate("root.getSelection().removeAllRanges(); root.querySelector('.final-response').scrollIntoView({block:'center'});");
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 1, y: 1}, shell);
  const opacity = () => evaluate("return getComputedStyle(root.querySelector('.final-response .response-actions')).opacity;");
  assert.equal(await opacity(), '0', 'Toolbar is hidden until hovered or focused');
  await screenshot('response-toolbar-hidden');
  const rect = await evaluate("const r=root.querySelector('.final-response').getBoundingClientRect(); return {x:r.x+10,y:r.y+25,height:r.height};");
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: rect.x, y: rect.y}, shell);
  assert.equal(await opacity(), '1');
  assert.equal(await evaluate("return root.querySelector('.final-response').getBoundingClientRect().height;"), rect.height, 'Hover must not shift the response');
  await screenshot('response-toolbar-hover');

  // Capture the Clipboard API boundary without modifying the user's OS clipboard.
  await evaluate(`window.copyCalls=[]; window.failCopy=false; window.originalWriteText=navigator.clipboard.writeText;
    navigator.clipboard.writeText=async text=>{if(window.failCopy) throw new Error('Clipboard unavailable'); window.copyCalls.push(text);};`);
  try {
    await click('.final-response .response-copy');
    await until('copied feedback', () => evaluate("return root.querySelector('.final-response [role=status]').textContent==='Copied';"));
    assert.equal(await evaluate('return window.copyCalls.at(-1);'), finalResponse);
    await screenshot('response-copied');
    await until('copied feedback clears', () => evaluate("return root.querySelector('.final-response [role=status]').textContent==='';"));
    // The Markdown link remains operable, and Tab from it reveals the copy button.
    await evaluate("root.querySelector('.final-response table a').addEventListener('click', event=>{event.preventDefault();window.linkClicked=true;},{once:true});");
    await click('.final-response table a');
    assert.equal(await evaluate('return window.linkClicked;'), true);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 1, y: 1}, shell);
    for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9}, shell);
    assert.equal(await evaluate("return root.activeElement?.getAttribute('aria-label');"), 'Copy response');
    assert.equal(await opacity(), '1');
    await screenshot('response-toolbar-keyboard');
    await evaluate('window.failCopy=true;');
    for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? {text: '\r', unmodifiedText: '\r'} : {})}, shell);
    await until('copy error feedback', () => evaluate("return root.querySelector('.final-response [role=status]').textContent.includes('Couldn’t copy');"));
    assert.equal(await evaluate('return window.copyCalls.length;'), 1, 'Failed writes must not report success');
    await screenshot('response-copy-error');
    await evaluate('window.failCopy=false;');
    await click('.final-response .response-copy');
    await until('copy retry', () => evaluate("return root.querySelector('.final-response [role=status]').textContent==='Copied';"));
    assert.equal(await evaluate('return window.copyCalls.length;'), 2);
    await click('.work-heading');
    await click('.work-timeline .response-copy');
    await until('commentary copied', () => evaluate('return window.copyCalls.length===3;'));
    assert.equal(await evaluate('return window.copyCalls.at(-1);'), 'Checking the conversation API and its pagination.');
    assert.equal(await evaluate("return root.querySelectorAll('.thinking .response-copy, .tool .response-copy, .user-message .response-copy').length;"), 0);
    await click('.work-heading');
  } finally {
    await evaluate('navigator.clipboard.writeText=window.originalWriteText;');
  }
  console.log('PASS: drag selection, hover/focus toolbar, Markdown copy, feedback/retry, links, and commentary actions');
}

export async function checkMarkdownTable(evaluate) {
  assert.deepEqual(await evaluate(`
    const table = root.querySelector('.final-response table');
    return {
      headers: [...table.querySelectorAll('th')].map(cell => cell.textContent),
      rows: table.querySelectorAll('tbody tr').length,
      bold: [...table.querySelectorAll('strong')].map(node => node.textContent),
      code: table.querySelector('code').textContent,
      link: table.querySelector('a').getAttribute('href'),
      alignment: [...table.querySelectorAll('th')].map(cell => getComputedStyle(cell).textAlign),
      markers: table.textContent.includes('**'),
      paragraphBold: !!root.querySelector('.final-response p strong'),
    };
  `), {headers: ['Feature', 'Status', 'Detail'], rows: 2, bold: ['Tables', 'Bold'], code: 'inline code',
    link: 'https://example.com/guide', alignment: ['left', 'center', 'right'], markers: false, paragraphBold: true});
  assert.equal(await evaluate(`
    const wrapper = root.querySelector('.final-response .markdown-table');
    const original = wrapper.style.width;
    wrapper.style.width = '160px';
    const overflows = wrapper.scrollWidth > wrapper.clientWidth && getComputedStyle(wrapper).overflowX === 'auto';
    wrapper.scrollLeft = 40;
    const scrolls = wrapper.scrollLeft > 0;
    wrapper.style.width = original;
    wrapper.scrollLeft = 0;
    return overflows && scrolls;
  `), true, 'Wide tables scroll within their wrapper');
}
