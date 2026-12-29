import {randomUUID} from 'node:crypto';
import {hydb} from '@438d/hydb';
import {z} from 'zod';
import {connections, sessionConnections, sessions} from '../store.mjs';
import {googleConnector} from './google.mjs';
import {googleAuth} from './google-auth.mjs';
import {macKeychain} from './keychain.mjs';

const idsInput = z.array(z.uuid()).max(16);
const definitions = [
  ['list_integrations', 'List connected accounts available to this conversation. Read-only; no confirmation needed.', z.object({}).strict()],
  ['load_integration', 'Discover read-only tools for an account when needed. Schemas are returned as data. Use cursor for more tools.', z.object({connectionId: z.uuid(), intent: z.string().max(500).optional(), cursor: z.number().int().min(0).max(200).default(0)}).strict()],
  ['call_integration_tool', 'Run a previously discovered read-only tool. Use its exact schema. Writes are unavailable.', z.object({handle: z.uuid(), arguments: z.record(z.string(), z.unknown())}).strict()],
];
export async function createConnectors(store, options = {}) {
  const vault = options.vault || macKeychain(store.directory), adapter = options.adapter || googleConnector(options.request);
  const revisions = new Map(), locks = new Map();
  const bump = id => revisions.set(id, (revisions.get(id) || 0) + 1);
  const locked = (id, fn) => {const result = (locks.get(id) || Promise.resolve()).catch(() => {}).then(fn); locks.set(id, result); result.finally(() => {if (locks.get(id) === result) locks.delete(id);}).catch(() => {}); return result;};
  const all = () => store.database.fetch(hydb.query(connections).many());
  async function connected(email, token, signal) {
    const previous = (await all()).find(row => row.email === email && row.state !== 'disconnected');
    const id = previous?.id || randomUUID();
    await locked(id, async () => {
      signal?.throwIfAborted(); await vault.set(id, token);
      try {
        signal?.throwIfAborted();
        await store.transact(tx => previous ? tx.update(connections, [id], {state: 'connected'})
          : tx.insert(connections, {id, connectorId: adapter.manifest.id, email, state: 'connected'}));
        bump(id);
      } catch (error) {if (!previous) await vault.remove(id).catch(() => {}); throw error;}
    });
    return id;
  }
  const auth = options.auth || await googleAuth(store.directory, vault, connected, options.request);
  async function validateIds(value) {
    const ids = [...new Set(idsInput.parse(value))];
    for (const id of ids) {const row = await store.get(connections, id); if (!row || row.connectorId !== adapter.manifest.id || row.state !== 'connected') throw new Error('Select a connected account.');}
    return ids;
  }
  const getGrants = async id => (await store.get(sessionConnections, id))?.connectionIds || [];
  return {
    // Registry boundary: UI and provider adapters only consume manifests and generic tools.
    manifest: adapter.manifest, validateIds,
    async saveGrants(id, value, tx) {
      const ids = await validateIds(value);
      if (tx) {await tx.insert(sessionConnections, {id, connectionIds: ids}); return;}
      if (!(await store.get(sessions, id))) throw new Error('Session not found.');
      await store.transact(async transaction => {
        if (await transaction.get(sessionConnections, [id])) await transaction.update(sessionConnections, [id], {connectionIds: ids});
        else await transaction.insert(sessionConnections, {id, connectionIds: ids});
      }); bump(id);
    },
    getGrants,
    async request(parts, body) {
      if (!parts.length && body === undefined) {
        const accounts = (await all()).filter(row => row.state !== 'disconnected'), status = auth.status();
        // Someone who already set up their own client keeps the feature.
        return {manifest: adapter.manifest, accounts, ...status, available: status.available !== false || status.configured || accounts.length > 0};
      }
      if (parts[0] === 'configure' && body) {await auth.configure(z.object({path: z.string().max(4096)}).strict().parse(body).path); return {ok: true};}
      if (parts[0] === 'connect' && body) return auth.begin();
      if (parts[0] === 'cancel' && body) {auth.cancel(); return {ok: true};}
      if (parts[1] === 'disconnect' && body) {
        const id = z.uuid().parse(parts[0]);
        if (!(await store.get(connections, id))) throw new Error('Account not found.');
        // Revoke local access before waiting for any remote operation.
        bump(id); await store.transact(tx => tx.update(connections, [id], {state: 'disconnected'}));
        return locked(id, async () => {
          let warning = '', cleanupFailed = false;
          try {await auth.revoke(id);} catch {warning = 'Local access removed. Google revocation failed; remove Hydra access in your Google account settings.';}
          try {await vault.remove(id);} catch {cleanupFailed = true; warning += ' Keychain cleanup failed. Retry disconnect to remove the stored credential.';}
          await store.transact(tx => tx.update(connections, [id], {state: cleanupFailed ? 'cleanup-required' : 'disconnected'})); bump(id);
          return {ok: true, warning};
        });
      }
      throw new Error('Unknown account request.');
    },
    context(sessionId, signal) {
      const handles = new Map(), grantRevision = revisions.get(sessionId) || 0;
      async function authorized(id, revision) {
        signal.throwIfAborted();
        if ((revisions.get(sessionId) || 0) !== grantRevision || !(await getGrants(sessionId)).includes(id)) throw new Error('Account access changed. Start a new turn.');
        const account = await store.get(connections, id);
        if (account?.connectorId !== adapter.manifest.id || account?.state !== 'connected' || (revision !== undefined && revision !== (revisions.get(id) || 0))) throw new Error('Account unavailable. Reconnect or load it again.');
        return account;
      }
      return {
        tools: definitions.map(([name, description, schema]) => ({name, description, inputSchema: z.toJSONSchema(schema)})),
        async call(name, input) {
          signal.throwIfAborted();
          const entry = definitions.find(item => item[0] === name); if (!entry) throw new Error('Unknown integration tool.');
          const args = entry[2].parse(input);
          let result;
          if (name === 'list_integrations') {
            const ids = await getGrants(sessionId);
            result = (await all()).filter(row => row.connectorId === adapter.manifest.id && ids.includes(row.id) && row.state === 'connected').map(row => ({connectionId: row.id, account: row.email, integration: adapter.manifest.name, capabilities: adapter.manifest.capabilities}));
          } else if (name === 'load_integration') {
            const account = await authorized(args.connectionId), revision = revisions.get(account.id) || 0;
            const tools = await adapter.discover();
            await authorized(account.id, revision);
            const words = (args.intent || '').toLowerCase().split(/\W+/).filter(word => word.length > 2);
            const score = tool => words.filter(word => `${tool.name} ${tool.description}`.toLowerCase().includes(word)).length;
            const ranked = [...tools].sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
            if (handles.size + 8 > 256) throw new Error('Too many loaded tools. Start a new turn.');
            result = {account: account.email, tools: ranked.slice(args.cursor, args.cursor + 8).filter(tool => tool.effect === 'read').map(tool => {
              const handle = randomUUID(); handles.set(handle, {tool, connectionId: account.id, revision});
              return {handle, name: tool.name, description: tool.description, inputSchema: tool.inputSchema, effect: 'read'};
            }), nextCursor: ranked.length > args.cursor + 8 ? args.cursor + 8 : null};
          } else {
            const loaded = handles.get(args.handle); if (!loaded || loaded.tool.effect !== 'read') throw new Error('Unknown tool handle. Load the integration first. Writes are not supported.');
            result = await locked(loaded.connectionId, async () => {
              const account = await authorized(loaded.connectionId, loaded.revision);
              let token;
              try {token = await auth.token(account.id);} catch {throw new Error('Reconnect this Google account or unlock macOS Keychain.');}
              await authorized(account.id, loaded.revision);
              return {account: account.email, result: await adapter.execute(loaded.tool, args.arguments, token, signal, account)};
            });
          }
          return {content: [{type: 'text', text: JSON.stringify(result)}]};
        },
      };
    },
    async close() {await auth.close(); await Promise.allSettled([...locks.values()]);},
  };
}
