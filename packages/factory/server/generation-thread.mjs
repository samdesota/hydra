import {Codex} from '@openai/codex-sdk';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {providerExecutable} from './providers.mjs';

// Present the same small response contract to both validated generators.
export function createGenerationThread({provider = 'codex', executable, source, directory}) {
  if (provider !== 'claude') return new Codex({codexPathOverride: executable}).startThread({workingDirectory: source, sandboxMode: 'read-only', approvalPolicy: 'never', networkAccessEnabled: false, webSearchMode: 'disabled'});
  const id = randomUUID();
  let started = false;
  async function run(prompt, {outputSchema, signal}) {
    // Claude's validator lacks the draft 2020-12 meta-schema that Zod declares by default.
    const {$schema, ...schema} = outputSchema;
    const args = ['--print', '--output-format', 'json', '--json-schema', JSON.stringify(schema), '--permission-mode', 'dontAsk', '--tools', 'Read,Glob,Grep', '--allowedTools', 'Read,Glob,Grep', '--strict-mcp-config', '--disallowedTools', 'mcp__*', '--no-chrome', started ? '--resume' : '--session-id', id];
    if (directory) args.push('--add-dir', directory);
    const executable = await providerExecutable('claude');
    const result = await new Promise((resolve, reject) => {
      const child = spawn(executable, args, {cwd: source, signal, stdio: ['pipe', 'pipe', 'pipe']});
      let output = '', errors = '';
      child.on('error', reject);
      child.stdout.on('data', chunk => {output += chunk; if (output.length > 8 * 1024 * 1024) {child.kill(); reject(new Error('Claude response exceeds the output limit.'));}});
      child.stderr.on('data', chunk => {errors = (errors + chunk).slice(-8192);});
      child.stdin.on('error', () => {}); child.stdin.end(prompt);
      child.on('close', code => {
        if (code !== 0) return reject(new Error(`Claude generation failed (${code}): ${errors}`));
        try {resolve(JSON.parse(output));} catch {reject(new Error('Claude returned invalid JSON.'));}
      });
    });
    started = true;
    if (result.is_error || result.subtype !== 'success') throw new Error(result.errors?.join('\n') || 'Claude did not finish generation.');
    if (!result.structured_output) throw new Error('Claude did not return structured output.');
    return {finalResponse: JSON.stringify(result.structured_output)};
  }
  return {run, async runStreamed(prompt, options) {
    return {events: (async function* () {
      yield {type: 'thread.started', thread_id: id};
      const result = await run(prompt, options);
      yield {type: 'item.completed', item: {type: 'agent_message', text: result.finalResponse}};
      yield {type: 'turn.completed'};
    })()};
  }};
}
