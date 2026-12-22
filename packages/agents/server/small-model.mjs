import {requestProvider} from './model-client.mjs';
import {claudeQuery} from './runtimes.mjs';

// One isolated, tool-free reply from the small model chosen for spelling
// (Settings → Models; Claude Haiku by default). Titles and web link
// descriptions use it; `input` is data, never instructions.
export async function claudeReply(system, input, signal, run, model = 'haiku') {
  const query = run || await claudeQuery();
  const abortController = new AbortController(), abort = () => abortController.abort();
  signal.addEventListener('abort', abort, {once: true});
  if (signal.aborted) abort();
  const stream = query({prompt: input, options: {
    model, tools: [], mcpServers: {}, settingSources: [], persistSession: false,
    maxTurns: 1, thinking: {type: 'disabled'}, abortController, systemPrompt: system,
  }});
  try {
    for await (const message of stream) if (message.type === 'result') {
      if (message.is_error || message.subtype !== 'success') throw new Error('Model reply unavailable');
      return String(message.result || '');
    }
    throw new Error('Missing model result');
  } finally {signal.removeEventListener('abort', abort); stream.close?.();}
}

export function configuredReply(settings, system, {fetcher = fetch, claude = claudeReply, missing = 'No small model configured.'} = {}) {
  return async (input, signal) => {
    const {spelling, keys} = await settings.read();
    signal.throwIfAborted();
    if (spelling.provider === 'anthropic') return claude(system, input, signal, undefined, spelling.model);
    const apiKey = keys[spelling.provider];
    if (!apiKey) throw new Error(missing);
    const response = await requestProvider({provider: spelling.provider, apiKey, signal,
      body: {model: spelling.model, messages: [{role: 'system', content: system}, {role: 'user', content: input}],
        ...(spelling.provider === 'gemini' ? {reasoning_effort: 'minimal'} : {reasoning: {enabled: false}}), max_tokens: 1024}}, fetcher);
    if (!response.ok) throw new Error('Model request failed.');
    const result = await response.json();
    return String(result.choices?.[0]?.message?.content || '');
  };
}
