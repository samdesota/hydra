import assert from 'node:assert/strict';
import test from 'node:test';
import {activitySummary, callTargets, describeTool, diffStat, stepTitle, thoughtBody, thoughtTitle, timeline, toolState} from '../src/tool-activity.ts';
import {claudeToolText, codexToolText} from '../adapters/tool-text.mjs';

let position = 0;
const tool = (id, text, status = 'completed') => ({id, itemId: id, kind: 'tool', text, status, position: ++position});
const thought = (id, text, status = 'completed') => ({id, itemId: id, kind: 'thinking', text, status, position: ++position});
const say = (id, text) => ({id, itemId: id, kind: 'commentary', text, status: 'completed', position: ++position});
const summary = (items, running = false) => activitySummary(items.map(describeTool), running);
const shape = entries => entries.map(entry => entry.type === 'step' ? entry.parts.map(part => part.id) : entry.id);

test('Codex and Claude tools share counted, readable summaries', () => {
  assert.equal(summary([tool('a', 'codex_apps · search_service.web_run'), tool('b', 'WebSearch'), tool('c', 'hydra_whiteboard · update_whiteboard_card')]), 'Searched the web, edited the board');
  assert.equal(summary([tool('a', 'mcp__hydra_whiteboard__create_whiteboard_card', 'inProgress')], true), 'Editing the board');
  // Older stored items have only a label line.
  assert.equal(summary([tool('a', 'Read'), tool('b', 'Read'), tool('c', 'Grep'), tool('d', 'Bash')]), 'Read 2 files, searched for 1 pattern, ran a command');
  assert.equal(summary([tool('a', 'Command · ls'), tool('b', 'Changed 3 files')]), 'Ran a command, edited 1 file');
  assert.equal(summary([tool('a', 'mcp__custom__getWeather')]), 'Used get Weather');
  // New items name their targets: reads count distinct files.
  const reads = [claudeToolText('Read', {file_path: '/r/src/turn.tsx'}), claudeToolText('Read', {file_path: '/r/src/turn.tsx'}), claudeToolText('Read', {file_path: '/r/src/main.tsx'})];
  assert.equal(summary(reads.map((text, i) => tool('r' + i, text))), 'Read 2 files');
  const running = [tool('a', claudeToolText('Grep', {pattern: 'timeline'})), tool('b', claudeToolText('Bash', {command: 'npm test'}), 'inProgress')];
  assert.equal(summary(running, true), 'Searched for 1 pattern, running a command');
  assert.equal(summary(running, false), 'Searched for 1 pattern, ran a command');
});

test('Codex commands with parsed read/list/search actions count as exploring', () => {
  const read = codexToolText({type: 'commandExecution', command: "sed -n 1,80p src/turn.tsx", commandActions: [{type: 'read', command: 'sed', name: 'turn.tsx', path: 'src/turn.tsx'}]});
  const search = codexToolText({type: 'commandExecution', command: 'rg -n timeline src', commandActions: [{type: 'search', command: 'rg', query: 'timeline', path: 'src'}]});
  const mixed = codexToolText({type: 'commandExecution', command: 'npm test', commandActions: [{type: 'unknown', command: 'npm test'}]});
  assert.deepEqual([read, search, mixed].map(text => describeTool(tool('x', text)).category), ['explore', 'explore', 'run']);
  assert.deepEqual(callTargets(describeTool(tool('x', read))), ['turn.tsx']);
  assert.deepEqual(callTargets(describeTool(tool('x', mixed))), ['npm test']);
  assert.equal(mixed, 'Command · npm test');
  const patch = codexToolText({type: 'fileChange', changes: [
    {path: 'src/a.ts', kind: {type: 'update'}, diff: '--- a\n+++ b\n@@\n-old\n+new\n+more'},
    {path: 'src/b.ts', kind: {type: 'add'}, diff: 'one\ntwo'}]});
  const call = describeTool(tool('p', patch));
  assert.equal(call.category, 'edit');
  assert.deepEqual(callTargets(call), ['a.ts', 'b.ts']);
  assert.deepEqual(diffStat([call]), {added: 4, removed: 1});
  assert.equal(activitySummary([call], false), 'Edited 2 files');
  assert.deepEqual(diffStat([describeTool(tool('e', claudeToolText('Edit', {file_path: 'x.ts', old_string: 'a', new_string: 'b\nc'})))]), {added: 2, removed: 1});
});

test('thinking leads a step; calls after it belong to it', () => {
  const work = [thought('t1', '**Locating the renderer**\n\nFind turn.tsx.'), tool('a', 'Command · npm test'), tool('b', 'Changed 1 files'),
    thought('t2', '**Checking results**'), tool('c', 'Command · npm run build')];
  const entries = timeline(work);
  assert.deepEqual(shape(entries), [['t1', 'a', 'b'], ['t2', 'c']]);
  assert.equal(stepTitle(entries[0]), 'Locating the renderer');
});

test('empty thinking never splits a group and consecutive thinking merges', () => {
  assert.deepEqual(shape(timeline([tool('a', 'Bash'), thought('empty', '  '), tool('b', 'Bash')])), [['a', 'b']]);
  const entries = timeline([thought('t1', '**First**'), thought('t2', '**Second**'), tool('a', 'Bash')]);
  assert.deepEqual(shape(entries), [['t1', 't2', 'a']]);
  assert.equal(stepTitle(entries[0]), 'Second');
});

test('commentary and reviews end a step; tools before any thinking form their own step', () => {
  const entries = timeline([tool('a', 'Bash'), say('c', 'Checking the API.'), tool('b', 'Bash'), {id: 'r', itemId: 'r', kind: 'auto-review', text: 'Approved', status: 'approved'}, thought('t', '**Next**')]);
  assert.deepEqual(shape(entries), [['a'], 'c', ['b'], 'r', ['t']]);
});

test('adjacent read-only steps merge into one explore step; other steps stay separate', () => {
  const read = file => claudeToolText('Read', {file_path: file});
  const entries = timeline([thought('t1', '**Find the turn view**'), tool('a', read('turn.tsx')), thought('t2', '**Check grouping**'), tool('b', claudeToolText('Grep', {pattern: 'timeline'})),
    thought('t3', '**Edit it**'), tool('c', claudeToolText('Edit', {file_path: 'turn.tsx', old_string: 'a', new_string: 'b'})),
    thought('t4', '**Look again**'), tool('d', read('main.tsx'))]);
  assert.deepEqual(shape(entries), [['t1', 'a', 't2', 'b'], ['t3', 'c'], ['t4', 'd']]);
  assert.equal(activitySummary(entries[0].calls, false), 'Read 1 file, searched for 1 pattern');
  assert.equal(stepTitle(entries[0]), 'Check grouping');
  // Step ids stay those of their first item, so open steps survive streaming.
  assert.deepEqual(entries.map(entry => entry.id), ['t1', 't3', 't4']);
  // A thought that has not led to a call yet stays visible until it does.
  assert.deepEqual(shape(timeline([thought('t1', '**A**'), tool('a', read('a.ts')), thought('t2', '**B**')])), [['t1', 'a'], ['t2']]);
});

test('step titles come from Codex headings or the first sentence of Claude thinking', () => {
  assert.equal(thoughtTitle('**Inspecting the composer**\n\nIt has three rows.\n\n**Planning changes**\n\nStart with CSS.'), 'Planning changes');
  assert.equal(thoughtTitle('The user wants grouping rules. I should read turn.tsx first.'), 'The user wants grouping rules.');
  assert.ok(thoughtTitle('word '.repeat(40)).endsWith('…'));
  assert.equal(thoughtBody('**Inspecting**\n\nIt has three rows.'), 'It has three rows.');
  assert.equal(thoughtBody('Checking the nearby note.'), '');
  assert.equal(thoughtBody('Checking the note. Then the mockup.'), 'Then the mockup.');
  assert.equal(thoughtBody('word '.repeat(40)), 'word '.repeat(40).trim());
});

test('provider status variants and interrupted turns never shimmer indefinitely', () => {
  for (const status of ['inProgress', 'in_progress', 'running']) {
    assert.equal(toolState(status, true), 'active');
    assert.equal(toolState(status, false), 'stopped');
  }
  assert.equal(toolState('failed', true), 'failed');
  assert.equal(toolState('completed', true), 'complete');
  assert.equal(toolState('cancelled', false), 'stopped');
  assert.equal(toolState('unexpected', false), 'unknown');
});
