import {readdir, realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {responseImage} from './response-images.mjs';
import path from 'node:path';
import {createModelSettings} from './model-settings.mjs';
import {configuredSpelling} from './spelling-provider.mjs';
import {createSpellingJobs} from './spelling.mjs';
import {sessions, turns, work, sessionApprovals, sessionEfforts, turnAttachments} from './store.mjs';
import {attachmentThumbnail} from './image-preview.mjs';
import {hydb} from '@438d/hydb';
import {z} from 'zod';

const providersInput = z.object({refresh: z.literal(true)}).strict();
const uploadInput = z.object({id: z.uuid(), offset: z.number().int().nonnegative(), data: z.string().max(400000).regex(/^[A-Za-z0-9+/]*=*$/)}).strict();
import {createProviderDiscovery, providerStatus} from './providers.mjs';

// Routes are matched on their parsed pathname, so refuse any route that URL parsing
// would rewrite (percent-encoded or backslash dot segments, `./`, `../`): a caller's
// allowlist only checks the raw route it sends.
export function canonicalRoute(route) {
  if (typeof route !== 'string' || route.length > 8192 || !route.startsWith('/') || route.startsWith('//')) throw new Error('Invalid agent request.');
  const query = route.indexOf('?');
  if (/[%\\]/.test(query < 0 ? route : route.slice(0, query))) throw new Error('Invalid agent request.');
  const url = new URL(route, 'https://agent.invalid');
  if (url.pathname + url.search !== route) throw new Error('Invalid agent request.');
  return url;
}

// Host-neutral request contract. Local transport is a private browser-owned pipe;
// a future authenticated remote transport can implement the same requests.
export function createRequests(store, service, epubLibrary, modelSettings = createModelSettings(store.directory), discoverProviders = createProviderDiscovery()) {
  // Folders a response image may come from: the conversation's own folders,
  // its managed workspace, its attachments, and Codex's generated images.
  const imageRoots = async session => [...session.folders, path.join(store.directory, 'empty', session.id), ...await store.attachmentDirectories(session.id),
    ...session.provider === 'codex' ? [path.join(process.env.CODEX_HOME || path.join(homedir(), '.codex'), 'generated_images')] : []];
  const spelling = createSpellingJobs(configuredSpelling(modelSettings));
  const publicSession = async ({resumeId, ...session}) => ({...session, waiting: !!service.waiting?.(session.id), approvalsReviewer: (await store.get(sessionApprovals, session.id))?.reviewer || 'user', effort: (await store.get(sessionEfforts, session.id))?.effort || ''});
  return async function request({path: route, body}) {
    const url = canonicalRoute(route);
    const parts = url.pathname.split('/').filter(Boolean);
    const number = name => {
      const value = Number(url.searchParams.get(name) || 0);
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid cursor.');
      return value;
    };
    if (url.pathname === '/model-settings' && body === undefined) return modelSettings.get();
    if (url.pathname === '/model-settings/connection') return modelSettings.connection(body);
    if (url.pathname === '/spelling-settings') return modelSettings.selectSpelling(body);
    if (url.pathname === '/apps-model-settings') return modelSettings.selectApps(body);
    if (url.pathname === '/agent-model-settings') return modelSettings.selectAgentDefault(body);
    if (url.pathname === '/spelling' || url.pathname.startsWith('/spelling/')) return spelling({path: url.pathname, body});
    if (parts[0] === 'accounts' && service.connectors) return service.connectors.request(parts.slice(1), body);
    if (parts[0] === 'epubs' && epubLibrary) return epubLibrary.request(parts.slice(1), body, url);
    if (url.pathname === '/providers') return discoverProviders(body === undefined ? undefined : providersInput.parse(body));
    if (url.pathname === '/providers/status' && body === undefined) return providerStatus(discoverProviders.results());
    // Conversation pages may only reach /providers routes, so the agent model preference lives here too.
    // Reading returns the model preference and the last picked effort. Writing saves only the effort:
    // the last model is recorded when a session starts, and the pinned default is set in Settings.
    if (url.pathname === '/providers/preference') {
      if (body !== undefined) await modelSettings.rememberAgentEffort(body);
      return {...(await modelSettings.get()).agents, effort: await modelSettings.agentEffort()};
    }
    if (url.pathname === '/config' && body === undefined) return {hostId: 'local', providers: Object.entries(service.adapters).map(([id, adapter]) => ({id, capabilities: adapter.capabilities}))};
    if (url.pathname === '/folders' && body === undefined) {
      const folder = await realpath(url.searchParams.get('path') || homedir());
      const query = (url.searchParams.get('q') || '').toLocaleLowerCase();
      const matches = (await readdir(folder, {withFileTypes: true}))
        .filter(e => e.isDirectory() && (!e.name.startsWith('.') || query.startsWith('.')) && e.name.toLocaleLowerCase().includes(query))
        .map(e => e.name).sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
      return {path: folder, parent: path.dirname(folder), home: homedir(), children: matches.slice(0, 200), total: matches.length};
    }
    if (url.pathname === '/attachments/upload' && body !== undefined) {
      const {id, offset, data} = uploadInput.parse(body);
      return store.stageAttachment(id, offset, data);
    }
    if (url.pathname === '/activity' && body === undefined) return {active: await store.activeSessions(), completed: await store.completedSessions()};
    if (url.pathname === '/sessions') {
      if (body === undefined) return Promise.all((await store.listSessions()).map(publicSession));
      const created = await service.create(body);
      // "Last used" means the last agent started; a failed save must not fail the launch.
      if (created.model) await modelSettings.rememberAgentModel({provider: created.provider, model: created.model}).catch(error => console.error('[agents] Could not remember agent model:', error));
      return publicSession(created);
    }
    if (parts[0] !== 'sessions' || !parts[1]) throw new Error('Unknown agent request.');
    const session = await store.get(sessions, parts[1]);
    if (!session) throw new Error('Session not found.');
    if (parts.length === 2 && body === undefined) return {session: await publicSession(session), turns: await store.listTurns(session.id, number('before') || undefined)};
    if (parts[2] === 'title' && parts.length === 3 && body !== undefined) return service.rename(session.id, body);
    if (parts[2] === 'model' && parts.length === 3 && body !== undefined) return service.configureModel(session.id, body);
    if (parts[2] === 'effort' && parts.length === 3 && body !== undefined) return service.configureEffort(session.id, body);
    if (parts[2] === 'approval-mode' && parts.length === 3 && body !== undefined) return service.configureApprovals(session.id, body);
    if (parts[2] === 'accounts' && service.connectors) {
      if (body === undefined) return service.connectors.getGrants(session.id);
      await service.connectors.saveGrants(session.id, body.connectionIds); return {ok: true};
    }
    if (parts[2] === 'turns' && body !== undefined) return service.send(session.id, body);
    if (parts[2] === 'approvals' && parts.length === 4 && body !== undefined) return service.approve(session.id, parts[3], body);
    if (parts[2] === 'cancel' && body !== undefined) {service.cancel(session.id); return {ok: true};}
    if (parts[2] === 'events' && body === undefined) return (await store.listEvents(session.id, number('after'))).map(event => ({sequence: event.sequence, ...event.data}));
    if (parts[2] === 'work' && body === undefined) {
      const turn = await store.get(turns, parts[3]);
      if (!turn || turn.sessionId !== session.id) throw new Error('Turn not found.');
      return store.listWork(turn.id, number('after'));
    }
    if (parts[2] === 'attachments' && parts[3] && body === undefined) {
      const rows = await store.database.fetch(hydb.query(turnAttachments).where(r => r.sessionId.eq(session.id)).many());
      const file = rows.flatMap(row => row.files).find(file => file.id === parts[3]);
      if (!file) throw new Error('Attachment not found.');
      if (parts[4] === 'thumbnail' && parts.length === 5) return attachmentThumbnail(store.attachmentPath(file));
      if (parts.length === 4) return store.readAttachment(file, number('offset'));
    }
    if (parts[2] === 'images' && parts.length === 3 && body !== undefined) return responseImage(body?.src, await imageRoots(session));
    if (parts[2] === 'payload' && body === undefined) {
      const item = await store.get(work, parts[3]);
      if (!item || item.sessionId !== session.id || !item.payload) throw new Error('Tool payload not found.');
      return store.readPayload(item.payload, number('offset'));
    }
    throw new Error('Unknown agent request.');
  };
}
