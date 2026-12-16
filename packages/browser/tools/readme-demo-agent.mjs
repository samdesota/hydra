// Scripted stand-in for the Codex CLI used by readme-screenshots.mjs. The real
// worker, storage and conversation UI run; only the model's replies are fixed,
// so README screenshots never call a live model.
if (process.argv.includes('app-server')) {
  const {fixtureServer} = await import('../../agents/tests/codex-fixture-server.mjs');
  await fixtureServer();
  process.exit(0);
}

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
const item = (id, fields) => emit({type: 'item.completed', item: {id, ...fields}});
const tool = (id, tool, args, text) => item(id, {type: 'mcp_tool_call', server: 'hydra', tool, arguments: args,
  result: {content: [{type: 'text', text}]}, status: 'completed'});

emit({type: 'thread.started', thread_id: 'readme-demo'});
if (prompt.includes('trip')) {
  item('plan', {type: 'reasoning', text: 'Reading the itinerary and the notes beside this conversation.'});
  tool('board', 'read_whiteboard', {}, '{"cards": 6}');
  item('answer', {type: 'agent_message', text: [
    'Here is a three-day plan that fits the notes on this board:',
    '',
    '| Day | Morning | Afternoon |',
    '| --- | --- | --- |',
    '| Fri | Ferry to the island | Coastal trail, 9 km |',
    '| Sat | Lighthouse tour | Tide pools at low water |',
    '| Sun | Farmers market | Ferry home at 16:30 |',
    '',
    'Pack layers: the forecast says **14–19 °C** with wind on the cliffs.',
  ].join('\n')});
} else {
  item('plan', {type: 'reasoning', text: 'Reading the article beside this conversation and comparing it with the saved one.'});
  tool('layout', 'read_tab_layout', {}, '{"panes": 2}');
  tool('read', 'read_page', {pane: 'right'}, '{"title": "Field notes: urban gardens"}');
  item('answer', {type: 'agent_message', text: [
    '## Summary',
    '',
    'Both articles agree that **shared plots** get used more when they sit within a ten-minute walk of home. They differ on watering:',
    '',
    '- *Field notes* favours drip lines on timers, citing a 40% drop in water use.',
    '- *Rooftop harvest* prefers hand watering, because volunteers check the beds more often.',
    '',
    'The article on the right has the full survey, including a map of the twelve plots.',
  ].join('\n')});
}
emit({type: 'turn.completed', usage: {input_tokens: 1, output_tokens: 1}});
