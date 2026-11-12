// Claude invokes this command with a structured lifecycle event on stdin.
// Keep terminal output and tool results out of the implementation handoff.
import {appendFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
let input = '';
for await (const chunk of process.stdin) {input += chunk; if (input.length > 4 * 1024 * 1024) throw new Error('Hook input too large.');}
const event = JSON.parse(input);
if (event.session_id === process.argv[3] && !event.agent_id) {
  const {hook_event_name: type, session_id: threadId, transcript_path: transcript, prompt, last_assistant_message: answer, notification_type: notification, tool_name: tool} = event;
  await appendFile(process.argv[2], JSON.stringify({id: randomUUID(), type, threadId, transcript, nativeImplement: /^\s*\/factory:implement(?:\s|$)/.test(prompt || ''), instructions: prompt?.replace(/^\s*\/factory:implement(?:\s+|$)/, '').trim(), handoff: answer?.trim() === 'Factory: start implementation.', notification, tool}) + '\n', {mode: 0o600});
}
