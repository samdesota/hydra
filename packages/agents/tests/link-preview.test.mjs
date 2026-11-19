import test from 'node:test';
import assert from 'node:assert/strict';
import {createLinkPreview, describePrompt, parsePage} from '../server/link-preview.mjs';
import {configuredReply} from '../server/small-model.mjs';

const png = Buffer.alloc(400, 1);
const html = `<html><head><title>Fallback &amp; title</title>
  <meta property="og:title" content="Behavioral &#39;Activation&#39;">
  <meta name="description" content="Meta description">
  <meta content="/images/cover.png" property="og:image">
  <script>var ignored = '<p>no</p>';</script></head>
  <body><nav>Menu</nav><p>Small   steps help.</p><style>p{}</style></body></html>`;

test('page metadata prefers Open Graph, resolves images and keeps readable text', () => {
  const page = parsePage(html, 'https://example.com/articles/1');
  assert.equal(page.title, "Behavioral 'Activation'");
  assert.equal(page.description, 'Meta description');
  assert.equal(page.image, 'https://example.com/images/cover.png');
  assert.equal(page.text, 'Menu Small steps help.');
  assert.equal(parsePage('<title>Only</title>', 'https://example.com').title, 'Only');
});

const fetcher = async url => String(url).endsWith('.png')
  ? new Response(png, {headers: {'content-type': 'image/png'}})
  : new Response(html, {headers: {'content-type': 'text/html; charset=utf-8'}});

test('fetched pages download their image; live tabs fall back to a screenshot', async () => {
  const preview = createLinkPreview({fetcher, describe: async () => ''});
  const fetched = await preview.page({url: 'https://example.com/a'}, AbortSignal.timeout(5000));
  assert.equal(fetched.title, "Behavioral 'Activation'");
  assert.deepEqual(fetched.image, {data: png.toString('base64'), mimeType: 'image/png'});
  const live = createLinkPreview({fetcher: async () => {throw new Error('offline');}, describe: async () => '',
    inspect: async tabId => ({url: 'https://example.com/a', title: 'Live ' + tabId, text: 'Signed-in view', screenshot: 'SHOT'})});
  const page = await live.page({url: 'https://example.com/a', tabId: '6b0e0d1c-6c5b-4a8e-9b53-0d6d8f3c2a11'}, AbortSignal.timeout(5000));
  assert.equal(page.title, 'Live 6b0e0d1c-6c5b-4a8e-9b53-0d6d8f3c2a11');
  assert.deepEqual(page.image, {data: 'SHOT', mimeType: 'image/jpeg'});
});

test('descriptions send page data to the small model and clean its reply', async () => {
  let input;
  const preview = createLinkPreview({fetcher, describe: async value => {input = JSON.parse(value); return '```\n"Practical steps for rebuilding self-esteem."\n```';}});
  assert.equal(await preview.description({url: 'https://example.com/a', title: 'T', text: 'Body'}, AbortSignal.timeout(5000)), 'Practical steps for rebuilding self-esteem.');
  assert.deepEqual(input, {url: 'https://example.com/a', title: 'T', metaDescription: '', text: 'Body'});
  const empty = createLinkPreview({fetcher, describe: async () => '  '});
  await assert.rejects(empty.description({url: 'https://example.com/a'}, AbortSignal.timeout(5000)), /Unusable/);
});

test('preview requests run as jobs and reject non-web URLs', async () => {
  const preview = createLinkPreview({fetcher, describe: async () => 'A page.'});
  assert.throws(() => preview.request({path: '/link-preview', body: {url: 'file:///etc/passwd'}}));
  const {id} = preview.request({path: '/link-preview/describe', body: {url: 'https://example.com/a', title: 'T'}});
  let result;
  for (let attempt = 0; attempt < 50 && (result = preview.request({path: `/link-preview/${id}`})).status === 'pending'; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(result, {status: 'done', result: 'A page.'});
  assert.throws(() => preview.request({path: `/link-preview/${id}`}), /expired/);
});

test('keyed providers describe links with the configured small model', async () => {
  const settings = {read: async () => ({spelling: {provider: 'gemini', model: 'flash'}, keys: {gemini: 'key'}})};
  let body;
  const reply = configuredReply(settings, describePrompt, {fetcher: async (url, init) => {body = JSON.parse(init.body); return new Response(JSON.stringify({choices: [{message: {content: 'A page.'}}]}));}});
  assert.equal(await reply('{}', AbortSignal.timeout(5000)), 'A page.');
  assert.equal(body.model, 'flash'); assert.equal(body.messages[0].content, describePrompt);
});
