import {test} from 'node:test';
import assert from 'node:assert/strict';
import {diffRange, patchLines} from '../src/diff-ranges.ts';
import {validateWalkthrough, walkthroughSchema} from '../server/walkthrough.mjs';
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
const files = [{path: 'code.ts', patch, oldLines: 21, newLines: 22}];
const result = reference => ({commitMessage: 'Update code', diagram: 'flowchart TB\n A --> B', summary: 'Change', sections: [{title: 'Change', body: 'Explanation', references: [reference]}], verification: 'Not run.', gaps: [], fileOrder: ['code.ts']});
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
test('new ranges must be present in the patch; legacy single-line references remain readable', () => {
  const reference = {path: 'code.ts', line: 3, endLine: 5, side: 'new'};
  assert.equal(validateWalkthrough(result(reference), files).sections[0].references[0].endLine, 5);
  for (const change of [{endLine: 2}, {endLine: 10}, {line: 10, endLine: 12}, {endLine: 100}, {path: 'missing.ts'}]) {
    assert.throws(() => validateWalkthrough(result({...reference, ...change}), files), /Invalid walkthrough diff range/);
  }
  const legacy = {path: 'code.ts', line: 10, side: 'new'};
  assert.equal(validateWalkthrough(result(legacy), files).sections[0].references[0].endLine, null);
  const schema = z.toJSONSchema(walkthroughSchema);
  assert.ok(schema.properties.sections.items.properties.references.items.required.includes('endLine'));
});
