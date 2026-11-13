import {test} from 'node:test';
import assert from 'node:assert/strict';
import {diffRange, patchLines} from '../src/diff-ranges.ts';
import {generateValidatedWalkthrough, walkthroughSchema} from '../server/walkthrough.mjs';
import {diffStat} from '../src/diff-ranges.ts';
import {shortDirectory, weaknessPrompt} from '../src/change-overview-text.ts';
import {z} from 'zod';
const patch = `diff --git a/code.ts b/code.ts
--- a/code.ts
+++ b/code.ts
@@ -2,4 +2,5 @@
 context
-old one
-old two
+new one
+new two
+new three
 tail
@@ -20,2 +21,2 @@
 distant context
-old end
+new end
\\ No newline at end of file
`;
const files = [{path: 'code.ts', status: 'M', patch, oldLines: 21, newLines: 22}];
const result = reference => ({commitMessage: 'Update code', summary: 'Change', components: [{change: 'changed', kind: 'component', name: 'Code', body: 'Explanation', files: ['code.ts'], diagram: null}],
  files: [{paths: ['code.ts'], label: null, summary: 'Changed.'}], platformApis: [], weaknesses: [{kind: 'defect', title: 'Off by one', body: 'Fails at the end.', references: [reference]}], verification: 'Not run.'});
test('inline ranges retain both sides of replacements and the original line numbers', () => {
  const excerpt = diffRange(patch, 'new', 3, 4);
  assert.deepEqual(excerpt.map(line => line.text), ['@@ -2,4 +2,5 @@', '-old one', '-old two', '+new one', '+new two', '+new three']);
  assert.deepEqual(excerpt.filter(line => line.kind === 'remove').map(line => line.old), ['3', '4']);
  assert.deepEqual(excerpt.filter(line => line.kind === 'add').map(line => line.new), ['3', '4', '5']);
  assert.deepEqual(diffRange(patch, 'old', 3, 4), excerpt);
});
test('separate hunks, context, no-newline markers and binary patches are handled faithfully', () => {
  assert.deepEqual(diffRange(patch, 'new', 2, 2).map(line => line.text), ['@@ -2,4 +2,5 @@', ' context']);
  const excerpt = diffRange(patch, 'old', 21);
  assert.deepEqual(excerpt.map(line => line.text), ['@@ -20,2 +21,2 @@', '-old end', '+new end', '\\ No newline at end of file']);
  assert.equal(excerpt.find(line => line.kind === 'add').new, '22');
  assert.deepEqual(diffRange('GIT binary patch\nabc', 'new', 1), []);
  assert.deepEqual(diffRange(patch, 'new', 10), []);
  assert.equal(patchLines(patch).find(line => line.text === ' tail').new, '6');
});
test('diff stats count added and removed lines; paths shorten to their outer directories', () => {
  assert.deepEqual(diffStat(patch), {added: 4, removed: 3});
  assert.deepEqual(diffStat('GIT binary patch\nabc'), {added: 0, removed: 0});
  assert.equal(shortDirectory('packages/app-kit/ui/css/styled-system/x.ts'), 'packages/…/css/styled-system/');
  assert.equal(shortDirectory('src/a.ts'), 'src/');
  assert.equal(shortDirectory('a.ts'), '');
  const schema = z.toJSONSchema(walkthroughSchema);
  assert.ok(schema.properties.weaknesses.items.properties.references.items.required.includes('line'));
});
test('selected weaknesses copy as numbered instructions with their files', () => {
  const text = weaknessPrompt([{kind: 'defect', title: 'Gap ignored', body: 'Inline style wins.\nUse a class.', references: [{path: 'ui/layouts.tsx', line: 117}, {path: 'guide.md', line: null}]}, {kind: 'risk', title: 'Slow build', body: 'Parses every file.', references: []}]);
  assert.equal(text, 'Please address these issues from the change overview:\n\n1. [Defect] Gap ignored\n   Inline style wins.\n   Use a class.\n   Files: ui/layouts.tsx:117, guide.md\n\n2. [Risk] Slow build\n   Parses every file.\n');
});

test('overview corrects an invalid file reference before returning the complete result', async () => {
  const prompts = [], invalid = result({path: 'code.ts', line: 23});
  const corrected = {...result({path: 'code.ts', line: 22}), fileOrder: ['code.ts']};
  const thread = {async runStreamed(prompt) {
    prompts.push(prompt);
    return {events: (async function* () {
      yield {type: 'item.completed', item: {type: 'agent_message', text: JSON.stringify(prompts.length === 1 ? invalid : corrected)}};
      yield {type: 'turn.completed'};
    })()};
  }};
  assert.deepEqual(await generateValidatedWalkthrough(thread, 'Explain', files, {}), corrected);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Invalid weakness reference: code.ts:23/);
  assert.match(prompts[1], /"path":"code.ts","status":"M","added":4,"removed":3/);
  let attempts = 0;
  thread.runStreamed = async () => {attempts++; return {events: (async function* () {
    yield {type: 'item.completed', item: {type: 'agent_message', text: JSON.stringify(invalid)}};
    yield {type: 'turn.completed'};
  })()};};
  await assert.rejects(generateValidatedWalkthrough(thread, 'Explain', files, {}), /Invalid weakness reference/);
  assert.equal(attempts, 3);
});
