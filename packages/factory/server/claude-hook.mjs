// Claude invokes this command with a structured lifecycle event on stdin.
// Keep terminal output and tool results out of the implementation handoff.
import {appendFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
let input = '';
for await (const chunk of process.stdin) {input += chunk; if (input.length > 4 * 1024 * 1024) throw new Error('Hook input too large.');}
const event = JSON.parse(input);
if (event.session_id === process.argv[3] && !event.agent_id) {
  const {hook_event_name: type, session_id: threadId, transcript_path: transcript, prompt, last_assistant_message: answer, notification_type: notification, tool_name: tool} = event;
  // Claude Code expands the plugin skill wherever the user types it, including
  // after other text and as the unqualified `/implement`.
  const command = /(^|\s)\/(?:factory:)?implement(?=\s|$)/;
  const nativeImplement = command.test(prompt || '');
  const instructions = nativeImplement ? prompt.replace(/(^|\s)\/(?:factory:)?implement(?:\s+|$)/, '$1').trim() : prompt?.trim();
  await appendFile(process.argv[2], JSON.stringify({id: randomUUID(), type, threadId, transcript, nativeImplement, instructions, handoff: answer?.trim() === 'Factory: start implementation.', notification, tool}) + '\n', {mode: 0o600});
}
