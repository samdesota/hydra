import {agentIdFromUrl} from '../../agents/src/tabs';
import {appIdFromUrl, parseAppUrl} from '../../app-kit/src/tabs';
import {boardIdFromUrl} from '../../whiteboard/src/model';
import type {FloatingWindow} from './floating-model';
import {matchIntegrationTab} from '../../integrations/src/bundled';
import type {SavedTab} from './model';
import {navigationUrl} from './navigation';
import {stackId, stackPanes, visibleInPane, type PanePlacement} from './panes';

// Agents in a tab conversation see and change the split panes of their own
// stack. The agent worker queues commands; the shell executes them against the
// workspace controller and replies (see packages/agents/server/tab-layout.mjs).

export const STALE_LAYOUT = 'The split-pane layout changed since you last read it. Call read_tab_layout, then retry with the current layout.';

// Structure only: membership, pane columns and tab order. URLs, titles and
// which tab is selected may change without forcing the agent to re-read.
function fingerprint(panes: string[][]) {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(panes)) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

export function describeAgentLayout(tabs: SavedTab[], sessionId: string, view: {selectedId: string; recentIds: readonly string[]; current: boolean}) {
  const self = tabs.find(tab => agentIdFromUrl(tab.url) === sessionId);
  if (!self) throw new Error('This conversation is not open in a tab. Ask the user to open it in a tab.');
  const panes = stackPanes(tabs, self.id);
  const selected = tabs.find(tab => tab.id === view.selectedId);
  return {
    conversationTabId: self.id,
    // Whether the user is looking at this stack right now.
    onScreen: view.current && !!selected && stackId(selected) === stackId(self),
    panes: panes.map((pane, index) => ({index, visibleTabId: visibleInPane(pane.tabs, view.selectedId, view.recentIds),
      tabs: pane.tabs.map(tab => ({id: tab.id, title: tab.title, url: tab.url, ...(tab.id === self.id ? {conversation: true} : {})}))})),
    fingerprint: fingerprint(panes.map(pane => pane.tabs.map(tab => tab.id))),
  };
}
export type AgentLayout = ReturnType<typeof describeAgentLayout>;

/** What a tab or floating window shows, so an agent can tell pages, apps and boards apart. */
export function contentKind(url: string) {
  if (agentIdFromUrl(url)) return {kind: 'agent conversation' as const};
  const boardId = boardIdFromUrl(url);
  if (boardId) return {kind: 'whiteboard' as const, boardId};
  const appId = appIdFromUrl(url);
  if (appId) return {kind: 'app' as const, appId};
  if (matchIntegrationTab(url)) return {kind: 'hydra page' as const};
  return {kind: 'web page' as const};
}
const describeTab = (tab: SavedTab) => ({tabId: tab.id, title: tab.title, url: tab.url, ...contentKind(tab.url)});

export const FLOATING_PANES = 'This conversation is a floating window, not a tab, so it has no split panes to change. Use the browser toolset to operate web tabs, or ask the user to open the conversation as a tab.';

/**
 * A floating conversation's view of the screen: the tab it is pinned to (if
 * any), the tabs visible in the panes of its workspace, and other windows
 * floating there. Titles and addresses only; page contents stay with the page.
 */
export function describeFloatingContext(tabs: SavedTab[], windows: FloatingWindow[], sessionId: string,
  view: {selectedId: string; recentIds: readonly string[]; current: boolean}) {
  const self = windows.find(row => agentIdFromUrl(row.url) === sessionId);
  if (!self) return undefined;
  const pinned = self.pinnedTabId ? tabs.find(tab => tab.id === self.pinnedTabId) : undefined;
  const selected = tabs.find(tab => tab.id === view.selectedId && tab.workspaceId === self.workspaceId);
  const visible = selected ? stackPanes(tabs, selected.id).flatMap((pane, index) => {
    const tab = tabs.find(row => row.id === visibleInPane(pane.tabs, view.selectedId, view.recentIds));
    return tab ? [{pane: index, ...describeTab(tab), ...(tab.id === view.selectedId ? {focused: true} : {})}] : [];
  }) : [];
  const shown = (row: FloatingWindow) => !row.pinnedTabId || visible.some(tab => tab.tabId === row.pinnedTabId);
  return {
    floating: true as const,
    conversationWindowId: self.id,
    // The tab the user pinned this window to, or null when it floats over every tab.
    pinnedTo: pinned ? describeTab(pinned) : null,
    // Whether the user can see this window right now.
    onScreen: view.current && !self.minimized && shown(self),
    userInThisWorkspace: view.current,
    // Left to right; `focused` marks the pane the user last used.
    visibleTabs: visible,
    otherFloatingWindows: windows.filter(row => row.id !== self.id && row.workspaceId === self.workspaceId && shown(row))
      .map(row => ({title: row.title, url: row.url, ...contentKind(row.url), ...(row.minimized ? {minimized: true} : {})})),
  };
}

/** Hydra pages (apps, whiteboards, books) or web addresses; never other agents or browser internals. */
export function agentTabTarget(input: string) {
  const value = input.trim();
  if (/^hydra-[a-z]+:\/\//i.test(value)) {
    if (agentIdFromUrl(value) || !(parseAppUrl(value) || matchIntegrationTab(value))) throw new Error('Unsupported Hydra address: ' + value);
    return value;
  }
  if (value === 'about:blank') return value;
  const url = navigationUrl(value);
  if (!/^https?:/.test(url)) throw new Error('Only http(s) addresses, about:blank and Hydra pages can be opened');
  return url;
}
const defaultTitle = (url: string) => {
  if (!/^https?:/.test(url)) return parseAppUrl(url) ? 'App' : 'New tab';
  try {return new URL(url).hostname || 'New tab';} catch {return 'New tab';}
};

export type LayoutCommand =
  | {type: 'read'; sessionId: string}
  | {type: 'open'; sessionId: string; expected: string; url: string; title?: string; pane?: PanePlacement; focus?: boolean}
  | {type: 'navigate'; sessionId: string; tabId: string; url: string}
  | {type: 'close'; sessionId: string; expected: string; tabId: string};

/** Requests from conversation pages (ui/agent-page.tsx), relayed by agents/server/agent-page.mjs. */
export type PageCommand =
  | {type: 'pageOpen'; sessionId: string; id: string}
  | {type: 'pageFlush'; sessionId: string};
export const isPageCommand = (command: {type: string}): command is PageCommand => command.type === 'pageOpen' || command.type === 'pageFlush';

interface Controller {
  state(): {workspaceId: string};
  selectionFor(id: string): string;
  historyFor(id: string): string[];
  openInPane(url: string, title: string, sourceId: string, placement?: PanePlacement, options?: {focus?: boolean; guard?: () => boolean}): Promise<SavedTab | undefined>;
  navigateTab(id: string, url: string): Promise<void>;
  closeTab(id: string): Promise<void>;
}

export function agentLayoutCommands(controller: Controller, tabs: () => SavedTab[], floating: () => FloatingWindow[] = () => []) {
  const floatingContext = (sessionId: string) => {
    const self = floating().find(row => agentIdFromUrl(row.url) === sessionId);
    if (!self || tabs().some(tab => agentIdFromUrl(tab.url) === sessionId)) return undefined;
    return describeFloatingContext(tabs(), floating(), sessionId, {selectedId: controller.selectionFor(self.workspaceId),
      recentIds: controller.historyFor(self.workspaceId), current: controller.state().workspaceId === self.workspaceId});
  };
  const describe = (sessionId: string) => {
    if (floatingContext(sessionId)) throw new Error(FLOATING_PANES);
    const self = tabs().find(tab => agentIdFromUrl(tab.url) === sessionId);
    const workspace = self?.workspaceId || '';
    return describeAgentLayout(tabs(), sessionId, {selectedId: controller.selectionFor(workspace), recentIds: controller.historyFor(workspace),
      current: controller.state().workspaceId === workspace});
  };
  const current = (sessionId: string, expected: string) => describe(sessionId).fingerprint === expected;
  const check = (sessionId: string, expected: string) => {if (!current(sessionId, expected)) throw new Error(STALE_LAYOUT);};
  const member = (sessionId: string, tabId: string) => {
    const layout = describe(sessionId);
    if (tabId === layout.conversationTabId) throw new Error('This is the conversation’s own tab.');
    if (!layout.panes.some(pane => pane.tabs.some(tab => tab.id === tabId))) throw new Error('That tab is not in this conversation’s tab stack. Call read_tab_layout for current tab IDs.');
  };
  return async function run(command: LayoutCommand) {
    if (command.type === 'read') return floatingContext(command.sessionId) || describe(command.sessionId);
    if (command.type === 'open') {
      const url = agentTabTarget(command.url), source = describe(command.sessionId).conversationTabId;
      const row = await controller.openInPane(url, command.title?.trim() || defaultTitle(url), source, command.pane ?? 'right',
        {focus: command.focus, guard: () => current(command.sessionId, command.expected)});
      if (!row) throw new Error(STALE_LAYOUT);
      const layout = describe(command.sessionId);
      return {opened: row.id, pane: layout.panes.findIndex(pane => pane.tabs.some(tab => tab.id === row.id)), layout};
    }
    if (command.type === 'navigate') {
      member(command.sessionId, command.tabId);
      await controller.navigateTab(command.tabId, agentTabTarget(command.url));
      return {navigated: command.tabId, layout: describe(command.sessionId)};
    }
    if (command.type === 'close') {
      check(command.sessionId, command.expected);
      member(command.sessionId, command.tabId);
      // Closing a stack's top tab closes its subtabs, including this conversation.
      if (tabs().some(tab => tab.parentTabId === command.tabId)) throw new Error('Closing the stack’s top tab would close this conversation too.');
      await controller.closeTab(command.tabId);
      return {closed: command.tabId, layout: describe(command.sessionId)};
    }
    throw new Error('Unknown layout command');
  };
}

/** Pull queued agent commands whenever the worker announces some. */
export function startAgentLayoutHost(request: <T>(path: string, body?: unknown) => Promise<T>, subscribe: (receive: (event: any) => void) => () => void,
  run: (command: LayoutCommand | PageCommand) => Promise<unknown>) {
  let draining = false, again = false;
  async function drain() {
    if (draining) {again = true; return;}
    draining = true;
    try {
      do {
        again = false;
        const commands = await request<{id: string; command: LayoutCommand | PageCommand}[]>('/layout-host/next', {});
        for (const {id, command} of commands) {
          try {await request('/layout-host/result', {id, result: await run(command)});}
          catch (error) {await request('/layout-host/result', {id, error: error instanceof Error ? error.message : String(error)}).catch(() => {});}
        }
        if (commands.length) again = true;
      } while (again);
    } catch (error) {console.error('Agent layout commands failed', error);}
    finally {draining = false;}
  }
  const stop = subscribe(event => {if (event?.layoutHost) void drain();});
  void drain();
  return stop;
}
