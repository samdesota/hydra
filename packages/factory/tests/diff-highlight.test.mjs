import {test} from 'node:test';
import assert from 'node:assert/strict';
import {highlightPatch, languageFor, lineTokens, maxHighlightedLines} from '../src/diff-highlight.ts';
import {diffRange, patchLines} from '../src/diff-ranges.ts';

const text = tokens => tokens.map(token => token.content).join('');
const colors = tokens => new Set(tokens.map(token => token.color));
const patch = `diff --git a/code.ts b/code.ts
--- a/code.ts
+++ b/code.ts
@@ -1,4 +1,5 @@
 const a = 1;
-const old = "<b>x</b>";
+const value = \`first
+second\`;
 /* start
  end */
@@ -40,2 +41,2 @@
-let tail = 1;
+let tail = 2;
\\ No newline at end of file
`;

test('languages are detected from the file path', () => {
  assert.equal(languageFor('src/app.tsx'), 'tsx');
  assert.equal(languageFor('server/x.MJS'), 'javascript');
  assert.equal(languageFor('a/b/style.css'), 'css');
  assert.equal(languageFor('tools/run.sh'), 'shellscript');
  assert.equal(languageFor('.bashrc'), 'shellscript');
  assert.equal(languageFor('README'), undefined);
  assert.equal(languageFor('image.png'), undefined);
});

test('tokens map to old and new line numbers and preserve the exact text', () => {
  const tokens = highlightPatch('code.ts', patch);
  assert.ok(tokens);
  for (const line of patchLines(patch)) {
    const row = lineTokens(tokens, line);
    if (line.kind === 'hunk' || line.hunk < 0 || line.text.startsWith('\\') || !line.text) assert.equal(row, undefined, line.text);
    else assert.equal(text(row), line.text.slice(1), line.text);
  }
  // A template literal spanning two added lines keeps string colouring on the second line.
  const second = lineTokens(tokens, patchLines(patch).find(line => line.text === '+second`;'));
  const first = lineTokens(tokens, patchLines(patch).find(line => line.text.startsWith('+const value')));
  assert.equal(second.find(token => token.content.includes('second')).color, first.find(token => token.content.includes('first')).color);
  // The comment continuation is coloured as a comment, not as code.
  const end = lineTokens(tokens, patchLines(patch).find(line => line.text === '  end */'));
  const start = lineTokens(tokens, patchLines(patch).find(line => line.text === ' /* start'));
  assert.deepEqual(colors(end), colors(start));
  assert.ok(colors(first).size > 1, 'code lines receive more than one colour');
});

test('excerpts reuse the full-file tokens by line number', () => {
  const tokens = highlightPatch('code.ts', patch);
  const excerpt = diffRange(patch, 'new', 41);
  assert.deepEqual(excerpt.map(line => text(lineTokens(tokens, line) || [])), ['', 'let tail = 1;', 'let tail = 2;', '']);
});

test('HTML-like content stays as token text', () => {
  const tokens = highlightPatch('code.ts', patch);
  const removed = lineTokens(tokens, patchLines(patch).find(line => line.kind === 'remove'));
  assert.equal(text(removed), 'const old = "<b>x</b>";');
});

test('unknown, binary, empty and oversized patches fall back to plain text', () => {
  assert.equal(highlightPatch('notes', patch), null);
  assert.equal(highlightPatch('image.ts', 'GIT binary patch\nabc'), null);
  assert.equal(highlightPatch('code.ts', ''), null);
  const huge = '@@ -1,1 +1,1 @@\n' + Array.from({length: maxHighlightedLines + 1}, (_, i) => ` line${i}`).join('\n');
  assert.equal(highlightPatch('big.ts', huge), null);
  assert.equal(highlightPatch('code.ts', patch), highlightPatch('code.ts', patch), 'results are cached');
});
