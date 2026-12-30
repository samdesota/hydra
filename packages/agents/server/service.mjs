import {duplicateConversations} from './duplicate.mjs';
import {sessionToolsets} from './toolsets.mjs';
import {createIntegrationRegistry} from '../../integrations/src/registry.ts';
import {approvalPreview} from './approval-preview.mjs';
import {approvalRegistry} from './approvals.mjs';
import {whiteboardContext, appBuildingGuidance} from './whiteboard-context.mjs';
import {openWhiteboardMcp} from './whiteboard-mcp.mjs';
import {randomUUID} from 'node:crypto';
import {mkdir, readFile, realpath, stat} from 'node:fs/promises';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {z} from 'zod';
import {hydb} from '@438d/hydb';
import {sessions, turns, work, events, sessionBoards, sessionApprovals, sessionEfforts, turnAttachments, MAX_ATTACHMENTS} from './store.mjs';
import {fallbackTitle} from './titles.mjs';
// Images go to the model as image input; every attachment is also readable as a local file.
import {imageTypes} from '../adapters/attachments.mjs';

// Codex uses its separate reviewer; Claude uses Claude Code's auto permission mode.
const autoReviewProviders = ['codex', 'anthropic'];
const modelInput = z.object({model: z.string().trim().min(1).max(200)}).strict();
// Effort names come from the provider's catalog (low, high, xhigh…); empty uses the model's default.
const effort = z.string().trim().max(40).regex(/^[a-z0-9_-]*$/);
const effortInput = z.object({effort}).strict();
const reviewerInput = z.object({approvalsReviewer: z.enum(['user', 'auto_review'])}).strict();
const attachmentInput = z.object({id: z.uuid(), name: z.string().trim().min(1).max(300), mimeType: z.string().max(200).regex(/^[\w.+-]+\/[\w.+-]+$/).or(z.literal('')),
  // Informational; the stored size is measured from the uploaded file.
  size: z.number().int().nonnegative().optional()}).strict();
const promptInput = z.object({id: z.uuid(), prompt: z.string().trim().max(100000), attachments: z.array(attachmentInput).max(MAX_ATTACHMENTS).default([])});
const formatSize = bytes => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
export function attachmentNote(files) {
  if (!files.length) return '';
  return '\n\nThe user attached these files to this message. They are saved locally; read them from these paths with your file tools.'
    + files.map(file => `\n- ${JSON.stringify(file.name)} (${file.mimeType || 'unknown type'}, ${formatSize(file.size)}${imageTypes.includes(file.mimeType) ? ', also included as an image' : ''}): ${file.path}`).join('');
}
// Hydra's own system prompt, appended to each provider's native one.
export const hydraSystemPrompt = 'You are running inside Hydra, a browser and workspace for agents. Use your native tools first. For research, use your own web search and web fetch tools. '
  + 'Use the browser toolset (tab control) only when the user asks you to open, look at, or act in a browser or app tab, never for general research. '
  + 'To show an image in your reply, embed it with Markdown image syntax, ![short description](source), where source is an http(s) URL or an absolute path to a PNG, JPEG, GIF or WebP file '
  + 'in this conversation\'s folders, its workspace, its attachments or your generated images. Hydra renders it inline; do not claim to show an image you have not embedded.';
// Claude Code reads CLAUDE.md, not AGENTS.md. When a folder has only AGENTS.md,
// give Claude its contents the way Codex would load them.
export async function agentsFallback(folder) {
  const read = name => readFile(path.join(folder, name), 'utf8').catch(error => {if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return null; throw error;});
  if (await read('CLAUDE.md') !== null || await read(path.join('.claude', 'CLAUDE.md')) !== null) return '';
  const text = await read('AGENTS.md');
  return text ? `\n\nInstructions from ${path.join(folder, 'AGENTS.md')}:\n${text.slice(0, 32000)}` : '';
}
const sessionInput = promptInput.extend({sessionId: z.uuid(), provider: z.enum(['codex', 'anthropic', 'open']),
  approvalsReviewer: z.enum(['user', 'auto_review']).default('user'), model: z.string().trim().max(200), effort: effort.default(''), connectionIds: z.array(z.uuid()).max(16).default([]), folders: z.array(z.string().min(1).max(4096)).max(16), whiteboard: z.object({boardId: z.uuid(), cardId: z.uuid()}).strict().optional()});
export async function createService(store, adapters, readBoard = async () => undefined, mutateCard, boardFiles, connectors, localIntegrations = [], titles, readPage) {
  const integrationRegistry = createIntegrationRegistry([...(connectors ? [connectors] : []), ...localIntegrations]);
  const notifications = new EventEmitter(); notifications.setMaxListeners(0);
  const running = new Map();
  let tail = Promise.resolve(), closing = false;
  const serial = operation => {const result = tail.then(operation); tail = result.catch(() => {}); return result;};
  async function publish(tx, sessionId, data) {
    const session = await tx.get(sessions, [sessionId]);
    const sequence = session.cursor + 1;
    await tx.update(sessions, [sessionId], {cursor: sequence});
    await tx.insert(events, {id: `${sessionId}-${sequence}`, sessionId, sequence, data});
  }
  const approvals = approvalRegistry(store, publish, notifications);
  // A model-made title replaces the first-line title once it arrives, unless the
  // title changed meanwhile. Failures keep the first line; nothing is retried.
  const titling = new Set();
  function retitle(sessionId, prompt, fallback) {
    if (!titles) return;
    const abort = new AbortController(), timer = setTimeout(() => abort.abort(), 30000);
    const entry = {sessionId, cancelled: false, abort, done: (async () => {
      try {
        const title = await titles(prompt, abort.signal);
        if (closing || !title || title === fallback) return;
        const changed = await store.transact(async tx => {
          const current = await tx.get(sessions, [sessionId]);
          if (entry.cancelled || !current || current.title !== fallback) return false;
          await tx.update(sessions, [sessionId], {title});
          await publish(tx, sessionId, {type: 'session', title});
          return true;
        });
        if (changed) notifications.emit(sessionId);
      } catch {} finally {clearTimeout(timer); titling.delete(entry);}
    })()};
    titling.add(entry);
  }
  async function endTurn(tx, sessionId, turnId, status, error = '', final = '', finalItemId = '') {
    const turn = await tx.get(turns, [turnId]);
    if (turn.status !== 'running') return;
    const result = {...turn, status, error, final, finalItemId, endedAt: Date.now()};
    const {id, ...values} = result;
    await tx.update(turns, [turnId], values);
    await tx.update(sessions, [sessionId], {activeTurn: ''});
    const attachments = (await tx.get(turnAttachments, [turnId]))?.files;
    await publish(tx, sessionId, {type: 'turn', turn: attachments ? {...result, attachments} : result});
  }
  async function finish(sessionId, turnId, ...outcome) {
    await approvals.clear(turnId);
    await store.transact(tx => endTurn(tx, sessionId, turnId, ...outcome));
    notifications.emit(sessionId);
  }
  // Whether the foreground agent is paused while its background work runs, so it
  // can take a message. Only a live run can, so this is not stored.
  async function setWaiting(sessionId, entry, event) {
    if (!event === !entry.waiting) return;
    // Set first: a page that reads the new cursor must also read the new state.
    entry.waiting = event;
    await store.transact(tx => publish(tx, sessionId, {type: 'waiting', waiting: !!event}));
    notifications.emit(sessionId);
  }
  // Provider processes cannot be assumed to survive a host restart. Keep history,
  // mark unfinished turns explicitly, and retain provider resume identities.
  for (const turn of await store.database.fetch(hydb.query(turns).where(r => r.status.eq('running')).many())) {
    await finish(turn.sessionId, turn.id, 'interrupted', 'Agent host restarted. Send a message to continue.');
  }
  // One provider run. A follow-up sent while the agent waits for background work
  // starts the next turn in the same run, so `entry.turn` can change.
  async function execute(session, entry) {
    const {abort} = entry, firstTurn = entry.turn;
    // Updates to earlier work stay with the turn that started it.
    const owners = new Map();
    const workKey = itemId => {
      if (!owners.has(itemId)) owners.set(itemId, entry.turn.id);
      return `${owners.get(itemId)}-${Buffer.from(itemId).toString('base64url')}`;
    };
    let completed = false, bridge, connectorBridge;
    try {
      const binding = await store.get(sessionBoards, session.id);
      // Retain the existing path so resumed sessions can import earlier outputs.
      const workspace = path.join(store.directory, 'empty', session.id);
      if (binding || !session.folders.length) await mkdir(workspace, {recursive: true, mode: 0o700});
      const folders = binding ? [...new Set([...session.folders, await realpath(workspace)])] : session.folders;
      const cwd = folders[0] || workspace;
      const runtimeSession = {...session, folders, managedWorkspace: !session.folders.length, approvalsReviewer: (await store.get(sessionApprovals, session.id))?.reviewer || 'user', effort: (await store.get(sessionEfforts, session.id))?.effort || ''};
      const openWhiteboard = async () => binding ? await whiteboardContext(readBoard, binding, session.id, mutateCard, boardFiles && {
        import: input => boardFiles.importFile(binding, session.id, input, folders, abort.signal),
        read: assetId => boardFiles.readFile(binding.boardId, assetId),
        path: boardFiles.filePath && (assetId => boardFiles.filePath(binding.boardId, assetId)),
        readCards: boardFiles.readCards && (ids => boardFiles.readCards(binding.boardId, ids)),
        remove: assetId => boardFiles.removeFile(binding, session.id, assetId),
        workspace: await realpath(workspace),
      }, async targetId => {
        // Only conversations bound to this same board are readable.
        if ((await store.get(sessionBoards, targetId))?.boardId !== binding.boardId) return undefined;
        const target = await store.get(sessions, targetId);
        return target && {title: target.title, turns: await store.sessionTurns(targetId)};
      }, readPage) : undefined;
      const whiteboard = await openWhiteboard();
      if (whiteboard) whiteboard.guidance += '\nWritable session workspace (also authorized for local imports): ' + JSON.stringify(await realpath(workspace));
      if (whiteboard && session.provider === 'anthropic') {bridge = await openWhiteboardMcp(whiteboard); whiteboard.mcp = bridge.config;}
      // Hydra's own approvals, for tools providers may otherwise call without
      // asking. With automatic review the provider's reviewer already decided on
      // this call before it got here (adapters/reviewed-tools.mjs), so the user is
      // not asked again. Omitting `bulk` keeps these out of "Approve all".
      const requestApproval = async ({title, question, details, approve, deny}) => {
        if (runtimeSession.approvalsReviewer === 'auto_review') return true;
        const itemId = `hydra-approval-${randomUUID()}`;
        const decision = Promise.withResolvers(); decision.promise.catch(() => {});
        const stop = () => decision.reject(new Error('Stopped before the user answered.'));
        const payload = {title, details, questions: [{id: 'decision', question, options: [approve, deny]}]};
        await serial(async () => {
          abort.signal.throwIfAborted();
          const {turn} = entry, key = workKey(itemId);
          if ((await store.get(turns, turn.id))?.status !== 'running') throw new Error('This turn has ended.');
          const payloadId = randomUUID(); await store.payload(payloadId, payload);
          const current = await store.get(sessions, session.id);
          const row = {id: key, sessionId: session.id, turnId: turn.id, itemId, position: current.cursor + 1, kind: 'approval', text: title, status: 'pending', payload: payloadId};
          await store.transact(async tx => {await tx.insert(work, row); await publish(tx, session.id, {type: 'work', item: row});});
          approvals.add(key, session.id, turn.id, {payload, respond: async answers => decision.resolve(answers.decision === approve.label), expire: stop}, abort.signal);
          notifications.emit(session.id);
        });
        abort.signal.addEventListener('abort', stop, {once: true});
        if (abort.signal.aborted) stop();
        try {return await decision.promise;} finally {abort.signal.removeEventListener('abort', stop);}
      };
      const contexts = integrationRegistry.all().map(integration => integration.context?.(session.id, abort.signal, {requestApproval, folders: [...new Set([...folders, cwd])], binding, workspace, approvals: !!adapters[session.provider]?.capabilities?.approvals})).filter(Boolean);
      const toolsets = await sessionToolsets(contexts, {signal: abort.signal, checkpoint: value => store.checkpoint(session.id + '-toolsets', value)});
      // Default profile workspaces are not projects. Only explicitly placed
      // workspace instructions apply, even when a dev profile is under a repo.
      const contents = async turn => {
        const attachments = ((await store.get(turnAttachments, turn.id))?.files || []).map(file => ({...file, path: store.attachmentPath(file)}));
        // Integrations may describe live state the agent should start from, e.g. its tab layout.
        const briefings = (await Promise.all(contexts.map(context => context.briefing?.()))).filter(Boolean);
        return {attachments, prompt: [turn.prompt + attachmentNote(attachments), ...briefings].join('\n\n')};
      };
      entry.message = async turn => ({...await contents(turn), overview: (await openWhiteboard())?.overview});
      const readableFolders = await Promise.all([...new Set(await store.attachmentDirectories(session.id))].map(folder => realpath(folder).catch(() => folder)));
      let {prompt, attachments: attached} = await contents(firstTurn);
      // Hydra's guidance is a system prompt, separate from the user's message.
      // Folder instruction files (AGENTS.md, CLAUDE.md) load natively.
      const hydraSystem = hydraSystemPrompt + (runtimeSession.managedWorkspace
        ? '\nThis conversation has no project folder; it runs in a managed Hydra workspace. Instructions from ancestor repositories do not apply.' + (whiteboard ? '' : '\n' + appBuildingGuidance)
        : session.provider === 'anthropic' ? await agentsFallback(cwd) : '')
        + (whiteboard ? '\n\n' + whiteboard.guidance : '');
      const adapter = adapters[session.provider];
      for (let round = 0; round <= toolsets.maxHandoffs; round++) {
        abort.signal.throwIfAborted();
        const appFolders = await toolsets.workspaceFolders();
        // Claude stores resume history under the original cwd. Grant app copies
        // as additional directories; keep the conversation's cwd stable.
        runtimeSession.folders = appFolders.length ? [...new Set([cwd, ...folders, ...appFolders])] : folders;
        const integrations = toolsets.context();
        if (integrations && session.provider === 'anthropic') {connectorBridge = await openWhiteboardMcp(integrations); integrations.mcp = connectorBridge.config;}
        let handoff = false;
        const appInstructions = await Promise.all(appFolders.map(folder => readFile(path.join(folder, 'AGENTS.md'), 'utf8').then(text => `Instructions for ${folder}:\n${text.slice(0, 32000)}`, error => {if (error.code === 'ENOENT') return ''; throw error;})));
        const system = hydraSystem + (appInstructions.some(Boolean) ? '\n\n' + appInstructions.filter(Boolean).join('\n') : '') + (toolsets.overview ? '\n\n' + toolsets.overview : '');
        // Images are part of the original message only; resumed rounds already have them in history.
        for await (const event of adapter.run({session: runtimeSession, prompt, system, whiteboard, integrations, cwd, signal: abort.signal,
          attachments: round ? [] : attached, readableFolders,
          checkpoint: value => store.checkpoint(session.id, value)})) {
          abort.signal.throwIfAborted();
          if (toolsets.pending && event.type === 'item' && ['commentary', 'answer'].includes(event.kind)) continue;
          await serial(async () => {
            if (event.type === 'resume') {
              runtimeSession.resumeId = event.id;
              await store.transact(tx => tx.update(sessions, [session.id], {resumeId: event.id}));
            } else if (event.type === 'waiting' || event.type === 'busy') {
              await setWaiting(session.id, entry, event.type === 'waiting' && !toolsets.pending ? event : undefined);
            } else if (event.type === 'approval-resolved') {
              await approvals.resolve(workKey(event.id));
            } else if (event.type === 'item' || event.type === 'approval') {
              if (event.type === 'approval') event.payload = await approvalPreview(event.payload, whiteboard);
              const key = workKey(event.id), turnId = owners.get(event.id);
              const previous = await store.get(work, key);
              const payloadId = event.payload === undefined ? previous?.payload || '' : randomUUID();
              if (event.payload !== undefined) await store.payload(payloadId, event.payload);
              const current = await store.get(sessions, session.id);
              const row = {id: key, sessionId: session.id, turnId, itemId: event.id,
                position: previous?.position || current.cursor + 1, kind: event.kind,
                text: event.text.slice(0, 100000), status: event.status || 'completed', payload: payloadId};
              await store.transact(async tx => {
                if (previous) {const {id, ...values} = row; await tx.update(work, [key], values);} else await tx.insert(work, row);
                if (!previous && event.kind === 'tool') {
                  const currentTurn = await tx.get(turns, [turnId]);
                  await tx.update(turns, [turnId], {toolCount: currentTurn.toolCount + 1});
                }
                await publish(tx, session.id, {type: 'work', item: row});
              });
              if (event.type === 'approval') approvals.add(key, session.id, turnId, event, abort.signal);
              notifications.emit(session.id);
            } else if (event.type === 'final') {
              if (toolsets.pending) {handoff = true; return;}
              entry.waiting = undefined;
              await finish(session.id, entry.turn.id, 'completed', '', event.text, event.itemId || '');
              completed = true;
            }
          });
          if (completed || handoff) break;
        }
        await connectorBridge?.close(); connectorBridge = undefined;
        if (completed) break;
        if (!handoff) throw new Error('Provider ended without a completed response.');
        if (session.provider !== 'open' && !runtimeSession.resumeId) throw new Error('Cannot resume this provider after loading tools.');
        prompt = 'Hydra updated the tools or authorized working directories and resumed this same conversation. Continue the original user task from history using the tools now available. Do not repeat completed actions or reload an already loaded toolset.';
      }
      if (!completed) throw new Error('Provider ended without a completed response.');
    } catch (error) {
      entry.waiting = undefined;
      await serial(() => finish(session.id, entry.turn.id, abort.signal.aborted ? 'cancelled' : 'failed',
        abort.signal.aborted ? 'Stopped by you.' : error.message));
    } finally {
      // Reviews that an earlier turn of this run started end with it.
      for (const turnId of entry.earlier) await serial(() => approvals.clear(turnId));
      await bridge?.close(); await connectorBridge?.close(); running.delete(session.id);
    }
  }
  // Returns the turn, or {ending} when the last run must finish closing first.
  async function startTurn(session, input) {
    const existing = await store.get(turns, input.id);
    if (existing) {
      const [saved] = await store.withAttachments([existing]);
      if (existing.sessionId !== session.id || existing.prompt !== input.prompt
        || (saved.attachments || []).map(file => file.id).join() !== input.attachments.map(file => file.id).join()) throw new Error('Request ID already used.');
      return saved;
    }
    if (!input.prompt && !input.attachments.length) throw new Error('Enter a message or attach a file.');
    if (new Set(input.attachments.map(file => file.id)).size !== input.attachments.length) throw new Error('Duplicate attachment.');
    const live = running.get(session.id);
    if (live && !session.activeTurn) return {ending: live.done};
    if (session.activeTurn && !live?.waiting) throw new Error('Wait for this turn or stop it first.');
    if (live && approvals.waiting(live.turn.id)) throw new Error('Answer the pending request first.');
    const files = [];
    for (const file of input.attachments) files.push({...file, size: await store.claimAttachment(file)});
    const turn = {id: input.id, sessionId: session.id, number: session.turnCount + 1, prompt: input.prompt,
      final: '', status: 'running', error: '', startedAt: Date.now(), endedAt: 0, toolCount: 0, finalItemId: ''};
    // The adapter takes the message now, so its run cannot end before the text is ready.
    const paused = live?.waiting, message = Promise.withResolvers();
    if (paused && !paused.followUp({id: turn.id, message: message.promise})) return {ending: live.done};
    if (paused) {
      live.waiting = undefined;
      live.abort.signal.addEventListener('abort', () => message.reject(new Error('Stopped.')), {once: true});
    }
    await store.transact(async tx => {
      if (paused) await endTurn(tx, session.id, live.turn.id, 'completed', '', paused.text, paused.itemId);
      await tx.insert(turns, turn);
      if (files.length) await tx.insert(turnAttachments, {id: turn.id, sessionId: session.id, files});
      await tx.update(sessions, [session.id], {turnCount: turn.number, activeTurn: turn.id});
      await publish(tx, session.id, {type: 'turn', turn: files.length ? {...turn, attachments: files} : turn});
    }).catch(error => {message.promise.catch(() => {}); message.reject(error); throw error;});
    // Not awaited: describing the tab layout may need the request pipe this call holds.
    if (paused) {
      live.earlier.push(live.turn.id); live.turn = turn;
      live.message(turn).then(message.resolve, message.reject);
    } else {
      const entry = {abort: new AbortController(), turn, earlier: [], waiting: undefined, done: null}; running.set(session.id, entry);
      entry.done = execute(session, entry).catch(error => {console.error('Agent persistence failure:', error.message);});
    }
    notifications.emit(session.id);
    return files.length ? {...turn, attachments: files} : turn;
  }
  return {
    notifications, adapters, connectors,
    waiting: id => !!running.get(id)?.waiting,
    rename: (id, value) => serial(async () => {
      if (closing) throw new Error('Agent host is stopping.');
      const {title} = z.object({title: z.string().trim().min(1).max(100)}).strict().parse(value);
      await store.transact(async tx => {
        if (!await tx.get(sessions, [id])) throw new Error('Session not found.');
        await tx.update(sessions, [id], {title});
        await publish(tx, id, {type: 'session', title});
        // Also protect an explicit choice identical to the first-line fallback.
        for (const entry of titling) if (entry.sessionId === id) {entry.cancelled = true; entry.abort.abort();}
      });
      notifications.emit(id);
      return {title};
    }),
    duplicate: (copies, commit) => serial(async () => {
      if (closing) throw new Error('Agent host is stopping.');
      return duplicateConversations({store, adapters, readBoard, running}, copies, commit);
    }),
    configureApprovals: (id, value) => serial(async () => {
      if (closing) throw new Error('Agent host is stopping.');
      const {approvalsReviewer} = reviewerInput.parse(value);
      const session = await store.get(sessions, id);
      if (!session || !autoReviewProviders.includes(session.provider)) throw new Error('Automatic review is available for Codex and Claude sessions only.');
      if (session.activeTurn || running.has(id)) throw new Error('Wait for this turn or stop it first.');
      const existing = await store.get(sessionApprovals, id);
      await store.transact(tx => existing ? tx.update(sessionApprovals, [id], {reviewer: approvalsReviewer}) : tx.insert(sessionApprovals, {id, reviewer: approvalsReviewer}));
      return {approvalsReviewer};
    }),
    // The model can change between turns; the provider is fixed for a session.
    configureModel: (id, value) => serial(async () => {
      if (closing) throw new Error('Agent host is stopping.');
      const {model} = modelInput.parse(value);
      const session = await store.get(sessions, id);
      if (!session) throw new Error('Session not found.');
      if (session.activeTurn || running.has(id)) throw new Error('Wait for this turn or stop it first.');
      await store.transact(tx => tx.update(sessions, [id], {model}));
      return {model};
    }),
    // Effort can change between turns, like the model.
    configureEffort: (id, value) => serial(async () => {
      if (closing) throw new Error('Agent host is stopping.');
      const {effort} = effortInput.parse(value);
      const session = await store.get(sessions, id);
      if (!session) throw new Error('Session not found.');
      if (session.activeTurn || running.has(id)) throw new Error('Wait for this turn or stop it first.');
      const existing = await store.get(sessionEfforts, id);
      await store.transact(tx => existing ? tx.update(sessionEfforts, [id], {effort}) : tx.insert(sessionEfforts, {id, effort}));
      return {effort};
    }),
    approve: (sessionId, key, value) => serial(() => approvals.answer(sessionId, key, value)),
    create: value => serial(async () => {
      if (closing) throw new Error('Agent host is stopping.');
      const input = sessionInput.parse(value);
      if (!autoReviewProviders.includes(input.provider) && input.approvalsReviewer !== 'user') throw new Error('Automatic review is available for Codex and Claude sessions only.');
      if (input.connectionIds.length && !connectors) throw new Error('Account connections unavailable.');
      if (connectors) await connectors.validateIds(input.connectionIds);
      if (!adapters[input.provider]) throw new Error('Provider unavailable.');
      let session = await store.get(sessions, input.sessionId);
      if (input.whiteboard) await whiteboardContext(readBoard, input.whiteboard, input.sessionId, mutateCard);
      if (session) {
        if (connectors && JSON.stringify([...(await connectors.getGrants(session.id))].sort()) !== JSON.stringify([...new Set(input.connectionIds)].sort())) throw new Error('Session already exists with different accounts. Reopen it to change account access.');
        const binding = await store.get(sessionBoards, session.id);
        if ((binding?.boardId || '') !== (input.whiteboard?.boardId || '') || (binding?.cardId || '') !== (input.whiteboard?.cardId || '')) throw new Error('Session belongs to a different context.');
      }
      if (!session) {
        const folders = [];
        for (const folder of input.folders) {
          if (!path.isAbsolute(folder)) throw new Error('Choose an absolute folder path.');
          const resolved = await realpath(folder);
          if (!(await stat(resolved)).isDirectory()) throw new Error('Workspace must be a folder.');
          if (!folders.includes(resolved)) folders.push(resolved);
        }
        if (input.provider === 'open' && !input.model) throw new Error('Enter the open model name.');
        if (!input.prompt && !input.attachments.length) throw new Error('Enter a message or attach a file.');
        const titlePrompt = input.prompt || input.attachments.map(file => file.name).join(', ');
        session = {id: input.sessionId, hostId: 'local', provider: input.provider, model: input.model, folders,
          title: fallbackTitle(titlePrompt), createdAt: Date.now(), cursor: 0, turnCount: 0, activeTurn: '', resumeId: ''};
        await store.transact(async tx => {
          await tx.insert(sessions, session);
          await tx.insert(sessionApprovals, {id: session.id, reviewer: input.approvalsReviewer});
          if (input.effort) await tx.insert(sessionEfforts, {id: session.id, effort: input.effort});
          if (connectors) await connectors.saveGrants(session.id, input.connectionIds, tx);
          if (input.whiteboard) await tx.insert(sessionBoards, {id: session.id, ...input.whiteboard});
        });
        retitle(session.id, titlePrompt, session.title);
      }
      if ((await startTurn(session, input)).ending) throw new Error('Wait for this turn or stop it first.');
      return store.get(sessions, session.id);
    }),
    async send(id, value) {
      while (true) {
        const turn = await serial(async () => {
          if (closing) throw new Error('Agent host is stopping.');
          const session = await store.get(sessions, id);
          if (!session) throw new Error('Session not found.');
          return startTurn(session, promptInput.parse(value));
        });
        if (!turn.ending) return turn;
        // The agent finished just before this message; start a new run after it.
        await turn.ending;
      }
    },
    cancel(id) {running.get(id)?.abort.abort();},
    async close() {closing = true; for (const entry of [...running.values(), ...titling]) entry.abort.abort();
      await Promise.all([...titling].map(entry => entry.done));
      await Promise.all([...running.values()].map(entry => entry.done)); await tail;
      await Promise.all(Object.values(adapters).map(adapter => adapter.close?.()));},
  };
}
