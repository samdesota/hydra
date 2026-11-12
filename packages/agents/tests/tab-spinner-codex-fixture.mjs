// Deterministic running turn with no external tools; exercise the real worker lifecycle.
import {access} from 'node:fs/promises';
if (process.argv.includes('app-server')) {
  const {fixtureServer} = await import('./codex-fixture-server.mjs');
  await fixtureServer();
} else {
  for await (const chunk of process.stdin) { /* Drain the prompt. */ }
  const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
  emit({type: 'item.completed', item: {id: 'working', type: 'agent_message', text: 'Checking recurring transactions…'}});
  while (!await access(process.env.HYDRA_AGENT_FIXTURE + '/release').then(() => true, () => false)) await new Promise(resolve => setTimeout(resolve, 30));
  emit({type: 'item.completed', item: {id: 'answer', type: 'agent_message', text: 'Finished checking transactions.'}});
  emit({type: 'turn.completed', usage: {input_tokens: 1, output_tokens: 1}});
}
