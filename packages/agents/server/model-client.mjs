import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {defaultAppsModel, endpoints, publicSettings} from './model-settings.mjs';
import {claudeQuery} from './runtimes.mjs';

// An OpenAI Chat Completions endpoint over Hydra's configured models, exposed
// as a `fetch` function rather than a network listener. Apps use the standard
// `openai` package with it; credentials never leave the worker.
//
// Supported: POST …/chat/completions (streaming and not) and GET …/models.
// Model ids are "default" (the user's Apps model) or "<provider>/<model>" for a
// connected model. Gemini and OpenRouter requests pass through with the stored
// key. Claude uses the existing sign-in through the Agent SDK, translated to
// the same response format; it ignores sampling and stop fields.
//
// Requests to OpenRouter's own API (https://openrouter.ai/api/…) are passed
// through with the stored key, so apps can use the official `@openrouter/sdk`
// (chat, responses, embeddings, the alpha Decisions API…) with
// `httpClient: new HTTPClient({fetcher: ai.fetch})`. The app's own credentials
// are dropped, and account endpoints that could mint, reveal or manage keys,
// billing or the organization are refused.

// Shared by spelling and apps: one OpenAI-compatible request to a keyed provider.
export function requestProvider({provider, apiKey, body, signal}, fetcher = fetch) {
  return fetcher(new URL('chat/completions', endpoints[provider]), {
    method: 'POST', signal,
    headers: {'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`},
    body: JSON.stringify(body),
  });
}

const number = z.number().nullable().optional();
const text = z.object({type: z.literal('text'), text: z.string()}).strict();
const message = z.object({
  role: z.enum(['system', 'developer', 'user', 'assistant']),
  content: z.union([z.string(), z.array(text)]),
  name: z.string().max(200).optional(),
}).strict();
const responseFormat = z.discriminatedUnion('type', [
  z.object({type: z.literal('text')}).strict(),
  z.object({type: z.literal('json_object')}).strict(),
  z.object({type: z.literal('json_schema'), json_schema: z.object({name: z.string(), description: z.string().optional(), schema: z.record(z.string(), z.unknown()).optional(), strict: z.boolean().nullable().optional()}).strict()}).strict(),
]);
// Fields outside this subset (tools, images, audio, logprobs…) are rejected so
// apps learn at once instead of silently getting different behavior.
const completionRequest = z.object({
  model: z.string().min(1).max(300),
  messages: z.array(message).min(1).max(2000),
  stream: z.boolean().nullable().optional(),
  stream_options: z.object({include_usage: z.boolean().optional()}).strict().nullable().optional(),
  max_tokens: z.number().int().positive().nullable().optional(),
  max_completion_tokens: z.number().int().positive().nullable().optional(),
  temperature: number, top_p: number, frequency_penalty: number, presence_penalty: number,
  seed: z.number().int().nullable().optional(),
  stop: z.union([z.string(), z.array(z.string()).max(4)]).nullable().optional(),
  response_format: responseFormat.optional(),
  n: z.literal(1).nullable().optional(),
  user: z.string().max(500).optional(),
}).strict();

const json = (status, value) => new Response(JSON.stringify(value), {status, headers: {'content-type': 'application/json'}});
const failure = (status, message, type = 'invalid_request_error', extra = {}) => json(status, {error: {message, type, param: null, code: null, ...extra}});
const contentText = content => typeof content === 'string' ? content : content.map(part => part.text).join('');

// Streams Claude text deltas using the existing sign-in. Tool-free, one turn.
export async function* claudeText({model, system, prompt, signal}, run) {
  const query = run || await claudeQuery();
  const abortController = new AbortController(), abort = () => abortController.abort();
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, {once: true});
  const stream = query({prompt, options: {
    model, tools: [], mcpServers: {}, settingSources: [], persistSession: false,
    maxTurns: 1, thinking: {type: 'disabled'}, abortController, includePartialMessages: true,
    systemPrompt: system || 'You are a helpful assistant.',
  }});
  let streamed = false;
  try {
    for await (const message of stream) {
      if (message.type === 'stream_event' && message.event?.type === 'content_block_delta' && message.event.delta?.type === 'text_delta') {
        streamed = true; yield {text: message.event.delta.text};
      } else if (message.type === 'result') {
        if (message.is_error || message.subtype !== 'success') {
          const detail = [message.result, ...(message.errors || [])].join(' ');
          const authentication = /401|failed to authenticate|oauth.*expired|not logged in/i.test(detail);
          throw Object.assign(new Error(authentication ? 'Claude is not signed in. Sign in to Claude in Hydra.' : 'Claude request failed.'), {status: authentication ? 401 : 502});
        }
        // Without partial messages the whole reply arrives with the result.
        if (!streamed && message.result) yield {text: message.result};
        yield {done: true, stop: message.stop_reason, usage: message.usage};
        return;
      }
    }
    throw Object.assign(new Error('Claude returned no result.'), {status: 502});
  } finally {signal?.removeEventListener('abort', abort); stream.close?.();}
}

// Chat history becomes one prompt for the Agent SDK. A single user message is
// sent as-is; longer conversations are supplied as a JSON transcript.
function claudePrompt(request) {
  const instructions = request.messages.filter(m => m.role === 'system' || m.role === 'developer').map(m => contentText(m.content));
  const format = request.response_format;
  if (format?.type === 'json_object') instructions.push('Respond with only a valid JSON object, without Markdown fences.');
  if (format?.type === 'json_schema') instructions.push(`Respond with only valid JSON, without Markdown fences, matching this JSON Schema:\n${JSON.stringify(format.json_schema.schema ?? {})}`);
  const turns = request.messages.filter(m => m.role === 'user' || m.role === 'assistant').map(m => ({role: m.role, content: contentText(m.content)}));
  if (!turns.length) throw Object.assign(new Error('messages must include a user message'), {status: 400});
  const prompt = turns.length === 1 && turns[0].role === 'user' ? turns[0].content
    : `Continue this conversation. Reply with only the assistant's next message.\n\n${JSON.stringify(turns)}`;
  return {system: instructions.join('\n\n'), prompt};
}

const openRouterOrigin = new URL(endpoints.openrouter).origin;
// First path segment under /api/v1 that apps may not reach: key and OAuth
// management can return API keys; the rest is account, billing and admin.
const openRouterAccount = new Set(['keys', 'key', 'auth', 'oauth', 'credits', 'activity', 'analytics', 'organization', 'workspaces', 'guardrails', 'byok', 'scim', 'vault', 'private-endpoints', 'private-providers', 'observability', 'external-users']);
const presetInference = /^presets\/[^/]+\/(chat\/completions|messages|responses)$/;
const openRouterBodyLimit = 64 * 1024 * 1024;
const credentialHeaders = ['authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'host', 'content-length'];
const responseHeadersDropped = ['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding'];

// Null when apps may call this OpenRouter API path, else the HTTP refusal.
export function openRouterAccess(method, pathname) {
  // URL parsing already resolved dot segments; refuse encoded separators, dots
  // and empty segments so the upstream router cannot see a different path.
  const path = pathname.toLowerCase();
  if (/%2f|%5c|%2e|\\|\/\//.test(path)) return {status: 400, message: 'Invalid OpenRouter API path.'};
  const match = /^\/api\/(v1|alpha)\/(.+?)\/?$/.exec(path);
  if (!match) return {status: 404, message: 'Hydra passes through OpenRouter API paths under /api/v1/ and /api/alpha/ only.'};
  if (match[1] === 'alpha') return null;
  const rest = match[2];
  if (openRouterAccount.has(rest.split('/')[0])) return {status: 403, message: `OpenRouter account endpoint /api/v1/${rest} is not available to apps.`};
  // Presets can be used, not edited.
  if (rest.startsWith('presets') && method !== 'GET' && !(method === 'POST' && presetInference.test(rest))) return {status: 403, message: 'OpenRouter presets are read-only for apps.'};
  return null;
}

export function createModelClient(settings, {fetcher = fetch, claude = claudeText} = {}) {
  async function catalog() {
    const value = await settings.read(), view = publicSettings(value);
    return {value, view, connected: view.connections.filter(c => c.connected).flatMap(c => c.models.map(m => ({id: `${c.provider}/${m.id}`, name: m.name, provider: c.provider, model: m.id})))};
  }
  async function resolve(id) {
    const {value, view, connected} = await catalog();
    const chosen = id === 'default' ? view.apps || defaultAppsModel : undefined;
    const match = chosen ? connected.find(m => m.provider === chosen.provider && m.model === chosen.model) : connected.find(m => m.id === id);
    if (!match) throw Object.assign(new Error(id === 'default' ? 'The Apps model is not connected. Choose one in Settings › Models.' : `Unknown or disconnected model "${id}". Use "default" or an id from GET /v1/models.`), {status: 404, code: 'model_not_found'});
    return {...match, apiKey: value.keys[match.provider]};
  }
  async function models() {
    const {view, connected} = await catalog();
    const apps = view.apps || defaultAppsModel;
    const chosen = connected.find(m => m.provider === apps.provider && m.model === apps.model);
    return [...(chosen ? [{id: 'default', name: `${chosen.name} (Apps model)`}] : []), ...connected.map(({id, name}) => ({id, name}))];
  }
  async function complete(request, signal) {
    const model = await resolve(request.model);
    if (model.provider !== 'anthropic') {
      const upstream = await requestProvider({provider: model.provider, apiKey: model.apiKey, signal, body: {...request, model: model.model}}, fetcher);
      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => '');
        return new Response(detail || JSON.stringify({error: {message: 'Model provider request failed.', type: 'upstream_error'}}), {status: upstream.status, headers: {'content-type': upstream.headers.get('content-type') || 'application/json'}});
      }
      return new Response(upstream.body, {status: upstream.status, headers: {'content-type': upstream.headers.get('content-type') || (request.stream ? 'text/event-stream' : 'application/json')}});
    }
    const {system, prompt} = claudePrompt(request);
    const id = `chatcmpl-${randomUUID()}`, created = Math.floor(Date.now() / 1000);
    const parts = claude({model: model.model, system, prompt, signal});
    const finish = stop => stop === 'max_tokens' ? 'length' : 'stop';
    const usage = value => value && {prompt_tokens: value.input_tokens, completion_tokens: value.output_tokens, total_tokens: value.input_tokens + value.output_tokens};
    if (!request.stream) {
      let content = '', end;
      for await (const part of parts) if (part.done) end = part; else content += part.text;
      return json(200, {id, object: 'chat.completion', created, model: model.id, choices: [{index: 0, message: {role: 'assistant', content, refusal: null}, finish_reason: finish(end?.stop), logprobs: null}], usage: usage(end?.usage)});
    }
    // Read the first part before answering so sign-in failures become HTTP errors.
    const iterator = parts[Symbol.asyncIterator]();
    const first = await iterator.next();
    const encoder = new TextEncoder();
    const chunk = (delta, finishReason = null, extra = {}) => encoder.encode(`data: ${JSON.stringify({id, object: 'chat.completion.chunk', created, model: model.id, choices: [{index: 0, delta, finish_reason: finishReason, logprobs: null}], ...extra})}\n\n`);
    let step = first, started = false;
    return new Response(new ReadableStream({
      async pull(controller) {
        try {
          if (!started) {started = true; controller.enqueue(chunk({role: 'assistant', content: ''}));}
          if (step.done) {controller.close(); return;}
          const part = step.value;
          if (part.done) {
            controller.enqueue(chunk({}, finish(part.stop)));
            if (request.stream_options?.include_usage) controller.enqueue(encoder.encode(`data: ${JSON.stringify({id, object: 'chat.completion.chunk', created, model: model.id, choices: [], usage: usage(part.usage)})}\n\n`));
            controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close(); return;
          }
          controller.enqueue(chunk({content: part.text}));
          step = await iterator.next();
        } catch (error) {controller.error(error);}
      },
      cancel() {void iterator.return?.();},
    }), {status: 200, headers: {'content-type': 'text/event-stream'}});
  }
  async function openRouter(request, url) {
    const refused = openRouterAccess(request.method, url.pathname);
    if (refused) return failure(refused.status, refused.message, refused.status === 403 ? 'permission_error' : 'invalid_request_error');
    // 401, not 5xx: generated SDKs retry 5xx for up to an hour.
    const apiKey = (await settings.read()).keys.openrouter;
    if (!apiKey) return failure(401, 'OpenRouter is not connected. Connect it in Settings › Models.', 'authentication_error');
    const headers = new Headers(request.headers);
    for (const name of credentialHeaders) headers.delete(name);
    headers.set('Authorization', `Bearer ${apiKey}`);
    let body;
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.body) {
      body = await request.arrayBuffer();
      if (body.byteLength > openRouterBodyLimit) return failure(413, 'OpenRouter request body is larger than 64 MiB.');
    }
    const upstream = await fetcher(new URL(url.pathname + url.search, openRouterOrigin), {method: request.method, headers, body, signal: request.signal, redirect: 'manual'});
    const responseHeaders = new Headers(upstream.headers);
    for (const name of responseHeadersDropped) responseHeaders.delete(name);
    return new Response(upstream.body, {status: upstream.status, statusText: upstream.statusText, headers: responseHeaders});
  }
  async function handle(input, init) {
    const request = new Request(input, init), url = new URL(request.url);
    try {
      if (url.origin === openRouterOrigin) return await openRouter(request, url);
      if (request.method === 'GET' && /\/models\/?$/.test(url.pathname)) {
        return json(200, {object: 'list', data: (await models()).map(m => ({id: m.id, object: 'model', created: 0, owned_by: 'hydra', name: m.name}))});
      }
      if (request.method !== 'POST' || !/\/chat\/completions\/?$/.test(url.pathname)) return failure(404, `Hydra AI supports POST /v1/chat/completions and GET /v1/models, not ${request.method} ${url.pathname}. For other OpenRouter APIs (Decisions, embeddings, responses…), send requests to https://openrouter.ai/api/… through ai.fetch, for example with @openrouter/sdk.`);
      let body;
      try {body = JSON.parse(await request.text());} catch {return failure(400, 'Request body must be JSON.');}
      const parsed = completionRequest.safeParse(body);
      if (!parsed.success) return failure(400, `Unsupported chat completion request: ${parsed.error.issues.map(issue => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; ')}`);
      return await complete(parsed.data, request.signal);
    } catch (error) {
      if (request.signal.aborted) throw error;
      return failure(error.status || 502, error.message || 'Model request failed.', error.status === 401 ? 'authentication_error' : error.status === 400 ? 'invalid_request_error' : 'api_error', error.code ? {code: error.code} : {});
    }
  }
  return {fetch: handle, models};
}
