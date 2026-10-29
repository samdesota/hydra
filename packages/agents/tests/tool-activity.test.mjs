import assert from 'node:assert/strict';
import test from 'node:test';
import {activityLabel, toolState, timelineGroups, groupLabel} from '../src/tool-activity.ts';

test('Codex and Claude names share readable activity labels', () => {
  for (const name of ['codex_apps · search_service.web_run', 'WebSearch', 'webSearch']) assert.equal(activityLabel(name, true), 'Searching the web');
  for (const name of ['hydra_whiteboard · update_whiteboard_card', 'mcp__hydra_whiteboard__create_whiteboard_card']) assert.equal(activityLabel(name, false), 'Edited the board');
  for (const [name, label] of [['Read','Reading files'], ['Grep','Searching files'], ['Glob','Searching files'], ['Edit','Editing files'], ['Write','Editing files'], ['Bash','Running a command'], ['Command · ls','Running a command'], ['WebFetch','Reading web pages'], ['Changed 3 files','Editing files'], ['mcp__custom__getWeather','Using get Weather']]) assert.equal(activityLabel(name, true), label);
});
test('provider status variants and interrupted turns never shimmer indefinitely', () => {
  for (const status of ['inProgress','in_progress','running']) {
    assert.equal(toolState(status, true), 'active');
    assert.equal(toolState(status, false), 'stopped');
  }
  assert.equal(toolState('failed', true), 'failed');
  assert.equal(toolState('completed', true), 'complete');
  assert.equal(toolState('cancelled', false), 'stopped');
  assert.equal(toolState('unexpected', false), 'unknown');
});
test('only consecutive tools group, preserving boundaries and deduplicating activities', () => {
  const tool = (id, text, status = 'completed') => ({id, kind:'tool', text, status});
  const calls = [tool('a','WebSearch'),tool('b','codex_apps · search_service.web_run'),tool('c','mcp__hydra_whiteboard__update_whiteboard_card','inProgress')];
  assert.equal(groupLabel(calls,true),'Searching the web, editing the board');
  for (const kind of ['commentary','thinking','approval']) {
    const groups = timelineGroups([...calls,{id:'break',kind},tool('d','Bash')]);
    assert.deepEqual(groups.map(group=>group.items.map(item=>item.id)),[['a','b','c'],['break'],['d']]);
  }
  assert.equal(groupLabel(calls.map(item=>({...item,status:'completed'})),false),'Searched the web, edited the board');
});
