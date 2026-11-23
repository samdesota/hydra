import {requestProvider} from './model-client.mjs';
import {parseSpellingResult, spellingPrompt, suggestSpelling} from './spelling.mjs';

// OpenRouter refuses `reasoning: {enabled: false}` for models that always
// reason (e.g. Gemini 3.x): "Reasoning is mandatory for this endpoint…".
const mandatoryReasoning = /reasoning is mandatory|cannot be disabled/i;

// Direct HTTP avoids starting an agent process for a small spelling request.
export function configuredSpelling(settings, fetcher = fetch, claude = suggestSpelling, log = console.error) {
  return async (value, signal) => {
    const {spelling, keys} = await settings.read();
    const config = {...spelling, keys};
    signal.throwIfAborted();
    if (config.provider === 'anthropic') return claude(value, signal, undefined, config.model);
    const apiKey = config.keys[config.provider];
    if (!apiKey) throw Object.assign(new Error('Configure the spelling provider in Settings.'), {code: 'configuration'});
    const request = reasoning => requestProvider({provider: config.provider, apiKey, signal,
      body: {model: config.model, messages: [{role: 'system', content: spellingPrompt}, {role: 'user', content: JSON.stringify(value)}],
        // Leave room for the small reasoning budget on models that require it.
        ...reasoning, max_tokens: 2048, response_format: {type: 'json_object'}}}, fetcher);
    let response = await request(config.provider === 'gemini' ? {reasoning_effort: 'minimal'} : {reasoning: {enabled: false}});
    let detail = response.ok ? '' : await errorDetail(response);
    // Retry once with the smallest reasoning budget for models that cannot disable it.
    if (config.provider === 'openrouter' && response.status === 400 && mandatoryReasoning.test(detail)) {
      response = await request({reasoning: {effort: 'minimal'}});
      detail = response.ok ? '' : await errorDetail(response);
    }
    if (!response.ok) {
      log(`Spelling ${config.provider}/${config.model} failed: ${response.status} ${detail}`.trim());
      throw Object.assign(new Error('Spelling provider request failed.'), {code: response.status === 401 || response.status === 403 ? 'api_authentication' : 'unavailable'});
    }
    const result = await response.json();
    const content = result.choices?.[0]?.message?.content;
    if (!content) {
      log(`Spelling ${config.provider}/${config.model} returned no content (finish_reason: ${result.choices?.[0]?.finish_reason ?? 'none'}).`);
      throw Object.assign(new Error('Spelling provider returned no content.'), {code: 'unavailable'});
    }
    return parseSpellingResult(content);
  };
}

// The provider's error message, for logs only; never the request or the key.
async function errorDetail(response) {
  try {
    const text = await response.text();
    try {return String(JSON.parse(text)?.error?.message ?? text).slice(0, 500);} catch {return text.slice(0, 500);}
  } catch {return '';}
}
