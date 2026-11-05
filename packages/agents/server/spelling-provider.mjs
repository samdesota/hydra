import {endpoints} from './model-settings.mjs';
import {parseSpellingResult, spellingPrompt, suggestSpelling} from './spelling.mjs';

// Direct HTTP avoids starting an agent process for a small spelling request.
export function configuredSpelling(settings, fetcher = fetch, claude = suggestSpelling) {
  return async (value, signal) => {
    const {spelling, keys} = await settings.read();
    const config = {...spelling, keys};
    signal.throwIfAborted();
    if (config.provider === 'anthropic') return claude(value, signal, undefined, config.model);
    const apiKey = config.keys[config.provider];
    if (!apiKey) throw Object.assign(new Error('Configure the spelling provider in Settings.'), {code: 'configuration'});
    const response = await fetcher(new URL('chat/completions', endpoints[config.provider]), {
      method: 'POST', signal,
      headers: {'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`},
      body: JSON.stringify({model: config.model, messages: [{role: 'system', content: spellingPrompt}, {role: 'user', content: JSON.stringify(value)}],
        // Leave room for the small reasoning budget on models that require it.
        ...(config.provider === 'gemini' ? {reasoning_effort: 'minimal'} : {reasoning: {enabled: false}}),
        max_tokens: 2048, response_format: {type: 'json_object'}}),
    });
    if (!response.ok) throw Object.assign(new Error('Spelling provider request failed.'), {code: response.status === 401 || response.status === 403 ? 'api_authentication' : 'unavailable'});
    const result = await response.json();
    return parseSpellingResult(result.choices?.[0]?.message?.content || '');
  };
}
