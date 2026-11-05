import {z} from 'zod';
import {defineIntegration} from '../../../integrations/src/registry.ts';
export const googleManifest = defineIntegration({id: 'hydra.google-workspace', version: '1.0.0', apiVersion: 1,
  name: 'Google Workspace', capabilities: ['Gmail: search and read mail'], scope: 'https://www.googleapis.com/auth/gmail.readonly'});

export async function googleJson(request, url, options = {}, maxBytes = 2_000_000) {
  const response = await request(url, {...options, redirect: 'error', signal: options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000)});
  if (!response.ok) {await response.body?.cancel(); throw new Error(response.status === 401 || response.status === 403
    ? 'Google access denied. Reconnect the account and check Gmail API access.' : `Google request failed (${response.status}). Try again later.`);}
  let text = '', bytes = 0;
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {bytes += chunk.length; if (bytes > maxBytes) throw new Error('Google result too large. Request a smaller page or metadata format.'); text += decoder.decode(chunk, {stream: true});}
  return JSON.parse(text + decoder.decode());
}

// Gmail's readonly scope and reviewed GET path boundary are the policy; schemas
// are discovered at runtime. No generated write operation is ever registered.
export function googleConnector(request = fetch) {
  let catalog;
  async function discover() {
    if (catalog && catalog.expires > Date.now()) return catalog.tools;
    const document = await googleJson(request, 'https://www.googleapis.com/discovery/v1/apis/gmail/v1/rest');
    const tools = [];
    function walk(resource) {
      for (const method of Object.values(resource.methods || {})) {
        if (method.httpMethod !== 'GET' || !method.scopes?.includes(googleManifest.scope)
          || !/^gmail\/v1\/users\/\{userId\}(?:\/[a-zA-Z{}]+)*$/.test(method.path)) continue;
        const shape = {};
        for (const [name, param] of Object.entries(method.parameters || {})) {
          if (name === 'userId') continue;
          let schema = param.type === 'integer' ? z.number().int().nonnegative() : param.type === 'boolean' ? z.boolean() : z.string().max(4096);
          if (param.enum) schema = z.enum(param.enum);
          if (param.repeated) schema = z.array(schema).max(100);
          if (name === 'maxResults') schema = z.number().int().min(1).max(50).default(20);
          if (!param.required && name !== 'maxResults') schema = schema.optional();
          shape[name] = schema.describe((param.description || '').slice(0, 1500));
        }
        const validator = z.object(shape).strict();
        tools.push({name: method.id, description: method.description.slice(0, 2000), effect: 'read',
          inputSchema: z.toJSONSchema(validator), validator, path: method.path, parameters: method.parameters});
      }
      for (const nested of Object.values(resource.resources || {})) walk(nested);
    }
    walk(document);
    if (!tools.length || tools.length > 200) throw new Error('Google tool catalog unavailable.');
    catalog = {tools: tools.sort((a, b) => a.name.localeCompare(b.name)), expires: Date.now() + 3600000};
    return catalog.tools;
  }
  return {manifest: googleManifest, discover,
    async execute(tool, input, token, signal, account) {
      // Tool object comes exclusively from this connector's current catalog.
      if (!(await discover()).includes(tool)) throw new Error('Tool catalog changed. Load the integration again.');
      const args = tool.validator.parse(input);
      let route = tool.path.replace('{userId}', 'me');
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(args)) {
        if (tool.parameters[key].location === 'path') {
          if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error('Invalid Google resource identifier.');
          route = route.replace(`{${key}}`, encodeURIComponent(value));
        } else for (const part of Array.isArray(value) ? value : [value]) query.append(key, String(part));
      }
      if (route.includes('{')) throw new Error('Missing Google resource identifier.');
      const result = await googleJson(request, `https://gmail.googleapis.com/${route}?${query}`, {headers: {Authorization: `Bearer ${token}`}, signal});
      function annotate(value) {
        if (!value || typeof value !== 'object') return;
        if (value.mimeType?.startsWith('text/') && typeof value.body?.data === 'string') value.body.decodedText = Buffer.from(value.body.data, 'base64url').toString('utf8');
        if (value.threadId && /^[a-zA-Z0-9]+$/.test(value.threadId)) value.webUrl = `https://mail.google.com/mail/?authuser=${encodeURIComponent(account?.email || '')}#all/${value.threadId}`;
        for (const child of Object.values(value)) if (typeof child === 'object') {
          if (Array.isArray(child)) child.forEach(annotate); else annotate(child);
        }
      }
      annotate(result); return result;
    },
  };
}
