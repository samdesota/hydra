import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';
import {webUrl} from './browser-url.mjs';

// One conversation's view of the browser. Playwright connects over CDP to a
// loopback WebSocket with an unguessable path and sees only the page targets
// the user let this conversation control (`policy.allowed`). Each relay has its
// own browser session (Target.attachToBrowserTarget), so auto-attach state and
// sessions never mix between conversations. Pages that are not allowed are
// resumed and released immediately (see `release`); both the browser session and
// page sessions accept only allowlisted methods, so operations on the user's
// profile (downloads, permissions, cookies, windows, closing) are refused or
// ignored. Focus changes are ignored so agents never steal the screen.

const ignored = new Set(['Browser.setDownloadBehavior', 'Browser.grantPermissions', 'Browser.resetPermissions', 'Browser.setPermission',
  'Browser.setWindowBounds', 'Target.activateTarget']);
const browserForwarded = new Set(['Browser.getVersion', 'Target.getBrowserContexts', 'Target.setDiscoverTargets']);
// Page sessions may use only what Playwright sends for the tools in
// browser-control.mjs. A granted page's DevTools session otherwise reaches the
// whole profile (any site's cookies, credentialed fetches, local files), so new
// methods are added here deliberately: a tool or Playwright upgrade that needs
// one logs "relay refused". Page.navigate and history entries are also limited
// to web pages, and Target.detachFromTarget to the session's own children.
const pageAllowed = new Set(Object.entries({
  Page: ['enable', 'getFrameTree', 'createIsolatedWorld', 'setLifecycleEventsEnabled', 'addScriptToEvaluateOnNewDocument', 'removeScriptToEvaluateOnNewDocument',
    'setFontFamilies', 'setInterceptFileChooserDialog', 'navigate', 'getNavigationHistory', 'navigateToHistoryEntry', 'handleJavaScriptDialog', 'getLayoutMetrics', 'captureScreenshot'],
  Runtime: ['enable', 'runIfWaitingForDebugger', 'addBinding', 'evaluate', 'callFunctionOn', 'getProperties', 'releaseObject'],
  DOM: ['describeNode', 'resolveNode', 'getFrameOwner', 'getBoxModel', 'getContentQuads', 'scrollIntoViewIfNeeded'],
  Input: ['dispatchMouseEvent', 'dispatchKeyEvent', 'dispatchDragEvent', 'insertText', 'setInterceptDrags'],
  Emulation: ['setFocusEmulationEnabled', 'setEmulatedMedia'],
  Network: ['enable'],
  Log: ['enable'],
  Inspector: ['enable'],
  Target: ['setAutoAttach', 'detachFromTarget'],
}).flatMap(([domain, methods]) => methods.map(method => `${domain}.${method}`)));
const RESUME_TIMEOUT = 3000;
const targetEvents = new Set(['Target.targetCreated', 'Target.targetInfoChanged', 'Target.targetDestroyed', 'Target.targetCrashed']);

export async function createRelay(root, policy, {log = () => {}} = {}) {
  const {sessionId: browserSession} = await root.send('Target.attachToBrowserTarget');
  const owned = new Map();          // sessionId -> {targetId, parent}
  const pages = new Map();          // targetId -> top-level sessionId forwarded to Playwright
  const seen = new Map();           // targetId -> top-level session auto-attached but not yet decided
  const waiters = new Map();        // targetId -> resolvers waiting for its page to be forwarded
  const creating = new Set();
  let client, autoAttach = false, closed = false, stopping, events = Promise.resolve();

  const visible = targetId => pages.has(targetId) || policy.allowed(targetId);
  const emit = (message, top) => {
    if (!client) return;
    const copy = {...message};
    if (top) delete copy.sessionId;
    client.send(JSON.stringify(copy));
  };
  // Chromium pauses every window.open popup in the browser while any client
  // auto-attaches, even with waitForDebuggerOnStart off and an attach event that
  // says waitingForDebugger: false. Detaching does not resume it, and a paused
  // popup freezes every page in its renderer, so always resume before detaching.
  const releases = new Set();
  function release(sessionId, targetId) {
    const operation = (async () => {
      try {await resume(sessionId);} catch (error) {
        // Turning auto-attach off drops its sessions, perhaps before this page resumed.
        if (error.cdp) await resumeDetached(targetId).catch(() => {});
      }
      await root.send('Target.detachFromTarget', {sessionId}, browserSession).catch(() => {});
    })();
    releases.add(operation);
    return operation.finally(() => releases.delete(operation));
  }
  async function resume(sessionId) {
    let timer;
    // A hung renderer never answers; do not hold its session for that.
    const timeout = new Promise(resolve => {timer = setTimeout(resolve, RESUME_TIMEOUT);});
    try {await Promise.race([root.send('Runtime.runIfWaitingForDebugger', {}, sessionId), timeout]);} finally {clearTimeout(timer);}
  }
  async function resumeDetached(targetId) {
    // Attached from the root session, so no relay treats it as a new page.
    const {sessionId} = await root.send('Target.attachToTarget', {targetId, flatten: true});
    try {await resume(sessionId);} finally {await root.send('Target.detachFromTarget', {sessionId}).catch(() => {});}
  }
  const disown = sessionId => {
    const entry = owned.get(sessionId);
    owned.delete(sessionId);
    if (entry && !entry.parent && pages.get(entry.targetId) === sessionId) pages.delete(entry.targetId);
    for (const [child, value] of owned) if (value.parent === sessionId) disown(child);
  };

  async function event(message) {
    const {method, params = {}, sessionId} = message;
    const top = sessionId === browserSession;
    if (method === 'Target.attachedToTarget') {
      const {sessionId: child, targetInfo} = params;
      if (top) {
        seen.delete(targetInfo.targetId);
        if (!client) {void release(child, targetInfo.targetId); return;}
        const page = targetInfo.type === 'page';
        let allowed = page && !pages.has(targetInfo.targetId) && policy.allowed(targetInfo.targetId);
        // A tab this conversation is opening may attach before its ID is known.
        if (page && !allowed && creating.size) {await Promise.allSettled([...creating]); allowed = !pages.has(targetInfo.targetId) && policy.allowed(targetInfo.targetId);}
        // Popups from controlled pages stay under the same conversation's control.
        if (page && !allowed && targetInfo.openerId && pages.has(targetInfo.openerId)) allowed = await policy.popup(targetInfo).catch(() => false);
        if (!allowed || !client) {void release(child, targetInfo.targetId); return;}
        owned.set(child, {targetId: targetInfo.targetId});
        pages.set(targetInfo.targetId, child);
      } else owned.set(child, {targetId: targetInfo.targetId, parent: sessionId});
      emit(message, top);
      if (top) {for (const resolve of waiters.get(targetInfo.targetId) || []) resolve(); waiters.delete(targetInfo.targetId);}
      return;
    }
    if (method === 'Target.detachedFromTarget') {
      if (!owned.has(params.sessionId)) return;
      disown(params.sessionId);
      emit(message, top);
      return;
    }
    if (top) {
      // Other browser-session events (downloads, other targets) stay private.
      if (targetEvents.has(method) && pages.has(params.targetInfo?.targetId || params.targetId)) emit(message, true);
      return;
    }
    emit(message, false);
  }
  const unsubscribe = root.on(message => {
    if (message.method === 'Hydra.closed') {void close(); return;}
    const {sessionId} = message;
    if (sessionId !== browserSession && !owned.has(sessionId)) return;
    // Record top-level attaches synchronously so a grant arriving while this
    // event waits in the queue does not attach the same page twice.
    if (sessionId === browserSession && message.method === 'Target.attachedToTarget') seen.set(message.params.targetInfo.targetId, message.params.sessionId);
    events = events.then(() => event(message)).catch(error => log('relay event failed', error));
  });

  function forwarded(targetId, timeout = 10000) {
    if (pages.has(targetId)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The new tab did not become available to the agent.')), timeout);
      const list = waiters.get(targetId) || [];
      list.push(() => {clearTimeout(timer); resolve();});
      waiters.set(targetId, list);
    });
  }
  async function browserMethod(method, params) {
    if (ignored.has(method)) return {};
    if (browserForwarded.has(method)) return root.send(method, params, browserSession);
    switch (method) {
      case 'Target.setAutoAttach':
        autoAttach = !!params.autoAttach;
        // Pausing every new tab in the browser for this agent would stall the user.
        return root.send(method, {...params, waitForDebuggerOnStart: false}, browserSession);
      case 'Target.getTargets': {
        const result = await root.send(method, params, browserSession);
        return {...result, targetInfos: (result.targetInfos || []).filter(info => pages.has(info.targetId))};
      }
      case 'Target.getTargetInfo':
        if (params.targetId && !visible(params.targetId)) throw new Error('No target with given id found');
        return root.send(method, params, browserSession);
      case 'Target.attachToTarget':
        if (!visible(params.targetId)) throw new Error('No target with given id found');
        return root.send(method, params, browserSession);
      case 'Target.detachFromTarget':
        if (!owned.has(params.sessionId)) throw new Error('No session with given id');
        return root.send(method, params, browserSession);
      case 'Browser.getWindowForTarget':
        if (!params.targetId || !visible(params.targetId)) throw new Error('No target with given id found');
        return root.send(method, params, browserSession);
      case 'Target.createTarget': {
        requireWebUrl(params.url || 'about:blank');
        const operation = policy.create(params.url || 'about:blank');
        creating.add(operation);
        let targetId;
        try {targetId = await operation;} finally {creating.delete(operation);}
        // Chromium reports a new page before answering createTarget; keep that order.
        if (autoAttach) {await grant(targetId); await forwarded(targetId);}
        return {targetId};
      }
    }
    throw new Error(`${method} is not available to agents in Hydra.`);
  }
  function requireWebUrl(url) {
    if (!webUrl(url)) throw new Error('Agents can only open web pages.');
  }
  async function pageMethod(method, params, sessionId) {
    if (method === 'Page.bringToFront') return {};
    if (!pageAllowed.has(method)) throw new Error(`${method} is not available to agents in Hydra.`);
    if (method === 'Page.navigate') requireWebUrl(params.url);
    if (method === 'Page.navigateToHistoryEntry') {
      // The user may have visited chrome:// or file:// pages in this tab.
      const {entries = []} = await root.send('Page.getNavigationHistory', {}, sessionId);
      requireWebUrl(entries.find(entry => entry.id === params.entryId)?.url);
    }
    if (method === 'Target.detachFromTarget' && owned.get(params.sessionId)?.parent !== sessionId) throw new Error('No session with given id');
    return root.send(method, params, sessionId);
  }
  async function message(text) {
    let request;
    try {request = JSON.parse(text);} catch {return;}
    const {id, method, params = {}, sessionId} = request;
    const respond = value => client?.send(JSON.stringify({id, ...value, ...(sessionId ? {sessionId} : {})}));
    try {
      if (typeof method !== 'string') throw new Error('Invalid request');
      let result;
      if (!sessionId) result = await browserMethod(method, params);
      else if (!owned.has(sessionId)) throw new Error('Session with given id not found.');
      else result = await pageMethod(method, params, sessionId);
      respond({result});
    } catch (error) {
      if (!error.cdp) log('relay refused', method, error.message);
      respond({error: error.cdp || {code: -32000, message: error.message}});
    }
  }

  const token = randomBytes(24).toString('base64url');
  const server = new WebSocketServer({host: '127.0.0.1', port: 0, path: '/' + token, maxPayload: 256 * 1024 * 1024});
  await once(server, 'listening');
  server.on('connection', socket => {
    if (client || closed || stopping) {socket.close(); return;}
    client = socket;
    socket.on('message', data => void message(String(data)));
    socket.on('close', () => {
      if (client !== socket) return;
      void stop();
    });
  });
  /** Leave no automation state (focus emulation, interception) or paused page behind. */
  function stop() {
    return stopping ||= (async () => {
      client = undefined; autoAttach = false;
      for (const [targetId, sessionId] of pages) void release(sessionId, targetId);
      pages.clear(); owned.clear();
      await Promise.all(releases);
      await root.send('Target.setAutoAttach', {autoAttach: false, waitForDebuggerOnStart: false}, browserSession).catch(() => {});
      // Popups that opened meanwhile were announced before that answer.
      await events;
      await Promise.all(releases);
    })().finally(() => {stopping = undefined;});
  }

  /** Make a newly allowed page visible to a connected Playwright. */
  async function grant(targetId) {
    if (!autoAttach || pages.has(targetId) || seen.has(targetId)) return;
    await root.send('Target.attachToTarget', {targetId, flatten: true}, browserSession);
  }
  /** Hide a page again; Playwright treats it as closed. */
  async function revoke(targetId) {
    const sessionId = pages.get(targetId);
    if (!sessionId) return;
    // End the agent's access first: resuming waits for the page, which may be hung.
    await root.send('Target.detachFromTarget', {sessionId}, browserSession).catch(() => {});
    void resumeDetached(targetId).catch(() => {});
  }
  async function close() {
    if (closed) return;
    closed = true;
    const stopped = stop();
    for (const socket of server.clients) socket.terminate();
    await new Promise(resolve => server.close(resolve));
    await stopped;
    unsubscribe();
    await root.send('Target.detachFromTarget', {sessionId: browserSession}).catch(() => {});
  }
  return {url: `ws://127.0.0.1:${server.address().port}/${token}`, grant, revoke, close, pages: () => [...pages.keys()]};
}
