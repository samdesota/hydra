import {createHash} from 'node:crypto';
import {openWhiteboardMcp} from '../server/whiteboard-mcp.mjs';
import {TOOL_WAIT_MS} from './tool-wait.mjs';
import {providerApproves} from './reviewed-tools.mjs';

const IDLE_MS = 15 * 60 * 1000, MAX_IDLE = 8;
export function codexSessions(connect, {idleMs = IDLE_MS, maxIdle = MAX_IDLE} = {}) {
  const entries = new Map();
  async function discard(entry) {
    if (entry.disposal) return entry.disposal;
    if (entries.get(entry.id) === entry) entries.delete(entry.id);
    clearTimeout(entry.timer); entry.client?.close();
    entry.disposal = Promise.all([entry.bridge?.close(), entry.connectorBridge?.close()]);
    await entry.disposal;
  }
  return {
    async acquire({session, cwd, signal, whiteboard, integrations, checkpoint, system = ''}) {
      signal.throwIfAborted();
      const key = JSON.stringify([cwd, session.managedWorkspace, session.model, session.folders, session.approvalsReviewer || 'user', whiteboard?.tools, whiteboard?.mcp, integrations?.tools, integrations?.mcp, system]);
      let entry = entries.get(session.id);
      if (entry?.active) throw new Error('This Codex conversation already has an active turn.');
      if (entry && (entry.key !== key || entry.client.healthy === false || entry.restart)) {await discard(entry); entry = undefined;}
      if (!entry) {
        entry = {id: session.id, key, active: true};
        try {
          let mcp = whiteboard?.mcp;
          if (whiteboard && !mcp) {entry.bridge = await openWhiteboardMcp(whiteboard); mcp = entry.bridge.config;}
          // Native Codex defaults otherwise apply, including its web search tool.
          const config = {...(session.managedWorkspace ? {project_doc_max_bytes: 0} : {}), 'sandbox_workspace_write.network_access': false,
            'sandbox_workspace_write.writable_roots': session.folders.slice(1)};
          if (whiteboard) for (const [name, value] of Object.entries({...mcp, enabled: true, required: true, enabled_tools: whiteboard.tools.map(tool => tool.name)})) {
            config[`mcp_servers.hydra_whiteboard.${name}`] = value;
          }
          if (whiteboard) config['mcp_servers.hydra_whiteboard.tools.import_whiteboard_file.approval_mode'] = 'approve';
          if (integrations) {
            let integrationMcp = integrations.mcp;
            if (!integrationMcp) {entry.connectorBridge = await openWhiteboardMcp(integrations); integrationMcp = entry.connectorBridge.config;}
            for (const [name, value] of Object.entries({...integrationMcp, enabled: true, required: true, enabled_tools: integrations.tools.map(tool => tool.name)})) config[`mcp_servers.hydra_integrations.${name}`] = value;
            config['mcp_servers.hydra_integrations.tool_timeout_sec'] = TOOL_WAIT_MS / 1000;
            for (const tool of integrations.tools) config[`mcp_servers.hydra_integrations.tools.${tool.name}.approval_mode`] = providerApproves(session, tool) ? 'prompt' : 'approve';
          }
          const lifetime = new AbortController();
          entry.client = await connect({signal: lifetime.signal, config});
          const abortSetup = () => entry.client.close();
          signal.addEventListener('abort', abortSetup, {once: true});
          try {
            signal.throwIfAborted();
            const initialized = await entry.client.request('initialize', {clientInfo: {name: 'hydra', version: '0.0.0'}, capabilities: {experimentalApi: true}});
            entry.client.notify('initialized');
            const effective = (await entry.client.request('config/read', {cwd, includeLayers: false})).config || {};
            // The notification contract below was verified against Codex 0.160.1.
            const version = initialized.userAgent?.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
            entry.autoReview = !!version && (+version[1] > 0 || +version[2] > 160 || (+version[2] === 160 && +version[3] >= 1))
              && effective.features?.guardian_approval !== false;
            entry.provider = effective.model_provider || 'openai';
            const providerConfig = effective.model_providers?.[entry.provider];
            entry.providerKey = createHash('sha256').update(JSON.stringify([entry.provider, providerConfig?.base_url || ''])).digest('hex');
            const saved = await checkpoint?.();
            entry.http = saved?.version === 1 && saved.transport === 'http' && saved.providerKey === entry.providerKey;
            entry.threadOptions = {};
            if (entry.http) {
              // Reserved built-in providers cannot be overridden in Codex 0.160.
              // Use its supported custom-provider equivalent; leave authentication
              // and endpoint selection to Codex. Never copy credentials to disk.
              if (entry.provider === 'openai') {
                entry.threadOptions = {modelProvider: 'hydra_http_openai', config: {
                  'model_providers.hydra_http_openai': {name: 'OpenAI', wire_api: 'responses', requires_openai_auth: true, supports_websockets: false},
                }};
              } else if (providerConfig) {
                entry.threadOptions = {config: {[`model_providers.${entry.provider}.supports_websockets`]: false}};
              } else throw new Error('This Codex provider cannot restore HTTP recovery. Update Codex or configure an HTTP-capable provider.');
            }
          } finally {signal.removeEventListener('abort', abortSetup);}
          signal.throwIfAborted();
          if (session.id) entries.set(session.id, entry);
        } catch (error) {await discard(entry); throw error;}
      }
      clearTimeout(entry.timer); entry.active = true; entry.bridge?.activate(whiteboard); entry.connectorBridge?.activate(integrations);
      const abort = () => {entry.client.close();};
      signal.addEventListener('abort', abort, {once: true});
      if (signal.aborted) abort();
      return {entry,
        async preferHttp(error) {
          // Rate limits, HTTP failures and generic retries are not proof of a
          // WebSocket problem. Only persist an explicit transport diagnosis.
          const details = `${error?.message || ''} ${error?.additionalDetails || ''}`;
          if (!/websocket/i.test(details) || entry.http || entry.restart) return;
          await checkpoint?.({version: 1, transport: 'http', providerKey: entry.providerKey});
          entry.restart = true;
        },
        async release(keep) {
          signal.removeEventListener('abort', abort); entry.bridge?.deactivate(); entry.connectorBridge?.deactivate(); entry.active = false;
          if (!keep || signal.aborted || !session.id || entry.client.healthy === false) {await discard(entry); return;}
          // Bound idle processes. Eviction loses socket state, never thread history.
          entry.timer = setTimeout(() => {void discard(entry);}, idleMs); entry.timer.unref();
          const idle = [...entries.values()].filter(value => !value.active);
          while (idle.length > maxIdle) await discard(idle.shift());
        },
      };
    },
    async close() {await Promise.all([...entries.values()].map(discard));},
  };
}
