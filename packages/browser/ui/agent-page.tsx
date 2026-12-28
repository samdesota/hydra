import {render} from 'solid-js/web';
// @ts-ignore Chromium-provided bridge
import {sendWithPromise, addWebUiListener} from 'chrome://resources/js/cr.js';
import {AgentView} from '../../agents/src/main';
import {api, browserAgentTransport, configureAgentEventWake, configureAgentTransport} from '../../agents/src/client';
import {AGENT_PAGE_TITLE, parseAgentPageUrl} from '../../agents/src/tabs';
import {DEFAULT_HUE} from './workspace-appearance';

// chrome://hydra-agent/<sessionId>[?board=&card=]: one agent conversation as a
// native page (overlay hydra/agent_page.cc), shown as a tab, floating window or
// whiteboard card. It runs apart from the shell, so the shell stays small and
// switching tabs keeps this document, its scroll position and draft.
// Its origin is not the shell's, so the theme, opening other conversations and
// whiteboard saves go through the agent worker (agents/server/agent-page.mjs).

type PageTheme = {theme: 'light' | 'dark'; hue: number};
function applyTheme(value: PageTheme | null) {
  const root = document.documentElement;
  const theme = value?.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  root.style.setProperty('--ds-hue', String(value?.hue ?? DEFAULT_HUE));
}

async function flushWhiteboards() {
  // Wait briefly for the shell to save pending board edits; a turn still
  // starts if no window answers.
  try {
    const {ticket} = await api<{ticket: string}>('/agent-page/flush', {});
    for (const started = Date.now(); Date.now() - started < 5000; await new Promise(resolve => setTimeout(resolve, 50)))
      if (await api<boolean>('/agent-page/flushed', {ticket})) return;
  } catch {}
}

function start() {
  const address = location.href.replace(/#.*$/, ''), page = parseAgentPageUrl(address);
  document.title = AGENT_PAGE_TITLE;
  applyTheme(null);
  configureAgentTransport(browserAgentTransport(message => sendWithPromise('hydraAgentRequest', message), true));
  // Session event notices replace polling once a ping echo proves this
  // browser delivers worker events to pages.
  const listeners = new Map<string, Set<() => void>>();
  let live = false;
  const ping = crypto.randomUUID();
  configureAgentEventWake({
    live: () => live,
    subscribe(id, listener) {
      const set = listeners.get(id) ?? new Set();
      listeners.set(id, set.add(listener));
      return () => {set.delete(listener); if (!set.size) listeners.delete(id);};
    },
  });
  addWebUiListener('hydra-agent-page-event', (json: string) => {
    try {
      const event = JSON.parse(json);
      if (event.agentPageTheme?.pages.includes(address)) applyTheme(event.agentPageTheme);
      if (event.agentPagePing === ping) live = true;
      if (event.agentPageEvents) for (const listener of listeners.get(event.agentPageEvents.sessionId) ?? []) listener();
    } catch {}
  });
  void api('/agent-page/ping', {ticket: ping}).catch(() => {});
  void api<PageTheme | null>('/agent-page/page-theme', {page: address}).then(applyTheme, () => {});
  const mount = document.createElement('div');
  mount.className = 'agent-host';
  mount.classList.toggle('agent-page-embedded', !!page?.whiteboard);
  document.body.append(mount);
  if (!page) {
    mount.textContent = 'This conversation address is not valid.';
    return;
  }
  render(() => <AgentView id={page.id} whiteboard={page.whiteboard}
    title={title => {if (title) document.title = title;}}
    open={id => void api('/agent-page/open', {from: page.id, id}).catch(() => {})}
    beforeSend={page.whiteboard ? flushWhiteboards : undefined}/>, mount);
  document.documentElement.dataset.hydraReady = 'true';
}

start();
