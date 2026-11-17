import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {until} from '../../browser/tools/cdp.mjs';

const dom = "document.querySelector('webui-browser-app').shadowRoot";
const tee = (shirt, print) => `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="700"><rect width="900" height="700" fill="#e9e4dc"/>
  <path d="M300 120 L380 90 Q450 140 520 90 L600 120 L720 220 L650 300 L600 260 L600 610 L300 610 L300 260 L250 300 L180 220 Z" fill="${shirt}"/>
  <circle cx="450" cy="330" r="70" fill="${print}"/><text x="450" y="460" font-family="Helvetica" font-size="40" font-weight="700" text-anchor="middle" fill="${print}">SUNDAY</text></svg>`;

// Exercises the real composer: file picker, remove, lightbox, send, paste, and
// reopening history so thumbnails and originals come from the worker.
export async function checkAttachments(context) {
  try {await run(context);} catch (error) {
    await context.screenshot('attachments-failure').catch(() => {});
    console.error(await context.evaluate("return root.querySelector('[role=alert]')?.textContent || '';").catch(() => ''));
    throw error;
  }
}
async function run({cdp, shell, evaluate, click, screenshot, artifacts}) {
  const files = {photo: path.join(artifacts, 'grey-tee.png'), detail: path.join(artifacts, 'print-detail.jpg'),
    sizing: path.join(artifacts, 'Size chart.pdf'), notes: path.join(artifacts, 'notes.txt')};
  await writeFile(files.photo, await sharp(Buffer.from(tee('#9a9da3', '#2f3b52'))).png().toBuffer());
  await writeFile(files.detail, await sharp(Buffer.from(tee('#2f3b52', '#f2c14e'))).resize(600).jpeg().toBuffer());
  await writeFile(files.sizing, '%PDF-1.4\n% fixture\n' + 'x'.repeat(300000));
  await writeFile(files.notes, 'Bought in May. Wear it most weekends.');

  await until('native setup', () => evaluate("return !!root.querySelector('[aria-label=\"First prompt\"]');"));
  await until('connected models', () => evaluate("return root.querySelector('[data-select-trigger][aria-label=\"Model\"]')?.textContent.includes('Test model');"));
  assert.equal(await evaluate("return !!root.querySelector('.setup [aria-label=\"Add files or folders\"]');"), true);
  await cdp.send('DOM.enable', {}, shell);
  async function choose(selector, paths) {
    const {result} = await cdp.send('Runtime.evaluate', {expression: `${dom}.querySelector(${JSON.stringify(selector)})`}, shell);
    assert.ok(result.objectId, `Missing ${selector}`);
    await cdp.send('DOM.setFileInputFiles', {files: paths, objectId: result.objectId}, shell);
  }
  const uploaded = () => evaluate("return root.querySelectorAll('.composer-attachments .attachment-card').length > 0 && !root.querySelector('.composer-attachments [role=progressbar]');");
  await choose('.setup input[type=file]', [files.photo, files.sizing, files.notes]);
  await until('setup attachments uploaded', uploaded);
  assert.deepEqual(await evaluate("return [...root.querySelectorAll('.composer-attachments .attachment-card')].map(card => card.title);"), ['grey-tee.png', 'Size chart.pdf', 'notes.txt']);
  assert.equal(await evaluate("return root.querySelector('.composer-attachments .attachment-file small').textContent;"), 'PDF');
  // A message may be only attachments; send stays available without text.
  assert.equal(await evaluate("return root.querySelector('[aria-label=\"Start agent\"]').disabled;"), false);
  await click('[aria-label="First prompt"]'); await cdp.send('Input.insertText', {text: 'What would go well with this tee?'}, shell);
  await click('.composer-attachments .attachment-card:nth-child(3)');
  await screenshot('attachments-01-setup-composer');

  await click('[aria-label="Remove notes.txt"]');
  assert.deepEqual(await evaluate("return [...root.querySelectorAll('.composer-attachments .attachment-card')].map(card => card.title);"), ['grey-tee.png', 'Size chart.pdf']);

  await click('[aria-label="View grey-tee.png"]');
  await until('composer lightbox', () => evaluate("return root.querySelector('dialog.attachment-lightbox')?.open && root.querySelector('dialog.attachment-lightbox img')?.complete;"));
  await screenshot('attachments-02-composer-lightbox');
  for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
  await until('lightbox closed', () => evaluate("return !root.querySelector('dialog.attachment-lightbox');"));

  await click('[aria-label="Start agent"]');
  await until('sent attachments', () => evaluate("return root.querySelectorAll('.turn-attachments .attachment-card').length === 2 && root.querySelector('.final-response')?.textContent.includes('I can see the photo');"));
  const [first] = (await readFile(path.join(artifacts, 'attachment-inputs.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const image = first.find(input => input.type === 'localImage');
  assert.ok(image, 'Codex receives the photo as image input');
  assert.deepEqual(await readFile(image.path), await readFile(files.photo));
  assert.match(first[0].text, /"Size chart\.pdf" \(application\/pdf, 293 KB\)/);
  assert.ok(!first[0].text.includes('notes.txt'), 'Removed files are not sent');
  assert.equal(await evaluate("return root.querySelectorAll('.composer-attachments').length;"), 0, 'Sending clears the composer');
  assert.ok(await evaluate("const cards = root.querySelector('.turn-attachments').getBoundingClientRect(), message = root.querySelector('.user-message').getBoundingClientRect(); return cards.bottom <= message.top;"), 'Cards sit above the message');
  await screenshot('attachments-03-sent-message');

  // Folders are fixed once a session starts, so the + menu only uploads files.
  await click('[data-select-trigger][aria-label="Add files"]');
  assert.deepEqual(await evaluate("return [...root.querySelectorAll('.ds-menu-select-panel:popover-open [role=option]')].map(e => e.textContent);"), ['Upload files…']);
  assert.equal(await evaluate("return !!root.querySelector('.ds-menu-select-panel:popover-open .ds-menu-select-action');"), false);
  await screenshot('attachments-03b-follow-up-add-menu');
  await evaluate("root.querySelector('.ds-menu-select-panel:popover-open').hidePopover();");

  // Follow-up: paste an image and send it without text.
  await evaluate(`const input = root.querySelector('[aria-label="Message agent"]'); input.focus();
    const bytes = Uint8Array.from(atob('${(await readFile(files.detail)).toString('base64')}'), c => c.charCodeAt(0));
    const data = new DataTransfer(); data.items.add(new File([bytes], 'print-detail.jpg', {type: 'image/jpeg'}));
    input.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true, composed: true}));`);
  await until('pasted attachment uploaded', uploaded);
  assert.equal(await evaluate("return root.querySelector('[aria-label=\"Send\"]').disabled;"), false);
  await screenshot('attachments-04-follow-up-composer');
  await click('[aria-label="Send"]');
  await until('image-only turn', () => evaluate("return root.querySelectorAll('.turn').length === 2 && root.querySelectorAll('.turn:last-child .turn-attachments img').length === 1 && !root.querySelector('.turn:last-child .user-message');"));

  // Reload the shell: thumbnails and the lightbox original now come from the worker.
  await cdp.send('Page.reload', {}, shell);
  await until('shell reloaded', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true'"));
  await until('reopened thumbnails', () => evaluate("return root.querySelectorAll('.turn-attachments img').length === 2 && [...root.querySelectorAll('.turn-attachments img')].every(img => img.complete && img.naturalWidth > 0 && img.src.startsWith('data:image/webp'));"));
  await evaluate("root.querySelector('.turn').scrollIntoView({block: 'start'});");
  await screenshot('attachments-05-reopened-history');
  await click('.turn:first-child [aria-label="View grey-tee.png"]');
  await until('history lightbox', () => evaluate("const img = root.querySelector('dialog.attachment-lightbox img'); return img?.complete && img.naturalWidth === 900;"));
  await screenshot('attachments-06-history-lightbox');
  await click('dialog.attachment-lightbox [aria-label="Close image viewer"]');
  await until('history lightbox closed', () => evaluate("return !root.querySelector('dialog.attachment-lightbox');"));
}
