import {createSignal, onCleanup} from 'solid-js';
import {agentIdFromUrl} from '../../agents/src/tabs';
import {agentTabTarget} from './agent-layout';
import type {SavedTab, Workspace} from './model';
import {stackPanes, type PanePlacement} from './panes';

// Agents operate web tabs the user lets them control (packages/agents/server/
// browser-control.mjs). The worker asks the shell, over the same queue as tab
// layout commands, to describe tabs, ask the user for permission, load tabs
// and open new ones. The shell shows which tabs are controlled and can stop it.

export type BrowserCommand =
  | {type: 'browserTabs'; sessionId: string}
  | {type: 'browserTab'; sessionId: string; tabId: string}
  | {type: 'browserPermission'; sessionId: string; tabId: string; agent: string; previous?: string}
  | {type: 'browserLoad'; sessionId: string; tabId: string}
  | {type: 'browserOpen'; sessionId: string; url: string};
export const isBrowserCommand = (command: {type: string}): command is BrowserCommand => command.type.startsWith('browser');

export const controllableUrl = (url: string) => /^(https?:|about:blank$)/.test(url);

export interface PermissionRequest {agent: string; previous?: string; tab: {title: string; url: string}}

/** One permission question at a time; later requests wait their turn. */
export function createPermissionQueue() {
  const [current, setCurrent] = createSignal<PermissionRequest & {answer: (allowed: boolean) => void}>();
  let tail = Promise.resolve();
  function ask(request: PermissionRequest) {
    const result = tail.then(() => new Promise<boolean>(resolve => setCurrent({...request, answer: allowed => {setCurrent(undefined); resolve(allowed);}})));
    tail = result.then(() => {}, () => {});
    return result;
  }
  return {ask, current};
}

interface Controller {
  ensureVisibleTabs(ids: string[]): Promise<void>;
  openInPane(url: string, title: string, sourceId: string, placement?: PanePlacement, options?: {focus?: boolean}): Promise<SavedTab | undefined>;
}

export function agentBrowserCommands(controller: Controller, tabs: () => SavedTab[], workspaces: () => Workspace[], ask: (request: PermissionRequest) => Promise<boolean>) {
  const conversation = (sessionId: string) => tabs().find(tab => agentIdFromUrl(tab.url) === sessionId);
  const stack = (sessionId: string) => {
    const self = conversation(sessionId);
    return new Set(self ? stackPanes(tabs(), self.id).flatMap(pane => pane.tabs.map(tab => tab.id)) : []);
  };
  const describe = (tab: SavedTab, members: Set<string>) => ({id: tab.id, title: tab.title, url: tab.url,
    workspace: workspaces().find(row => row.id === tab.workspaceId)?.name || '', inStack: members.has(tab.id)});
  const find = (id: string) => {
    const tab = tabs().find(row => row.id === id);
    if (!tab) throw new Error('That tab no longer exists. Call browser_list_tabs for current tabs.');
    return tab;
  };
  return async function run(command: BrowserCommand) {
    if (command.type === 'browserTabs') {
      const members = stack(command.sessionId);
      return {tabs: tabs().filter(tab => controllableUrl(tab.url)).slice(0, 300).map(tab => describe(tab, members))};
    }
    if (command.type === 'browserTab') return describe(find(command.tabId), stack(command.sessionId));
    if (command.type === 'browserPermission') {
      const tab = find(command.tabId);
      return {allowed: await ask({agent: command.agent, previous: command.previous, tab: {title: tab.title || 'Untitled tab', url: tab.url}})};
    }
    if (command.type === 'browserLoad') {
      if (!controllableUrl(find(command.tabId).url)) throw new Error('Only web pages can be controlled.');
      await controller.ensureVisibleTabs([command.tabId]);
      return {};
    }
    if (command.type === 'browserOpen') {
      const self = conversation(command.sessionId);
      if (!self) throw new Error('This conversation is not open in a tab, so it cannot open tabs. Ask the user to open the page, then control it.');
      const url = agentTabTarget(command.url);
      if (!controllableUrl(url)) throw new Error('Agents can only open web pages.');
      const row = await controller.openInPane(url, url === 'about:blank' ? 'New tab' : new URL(url).hostname, self.id, 'right');
      if (!row) throw new Error('Could not open the tab.');
      await controller.ensureVisibleTabs([row.id]);
      return {tabId: row.id};
    }
    throw new Error('Unknown browser command');
  };
}

export interface ControlledTab {tabId: string; sessionId: string; agent: string; acting: boolean}

/** Controlled tabs, refreshed when the worker announces a change. */
export function createBrowserControlState(request: <T>(path: string, body?: unknown) => Promise<T>, subscribe: (receive: (event: any) => void) => () => void) {
  const [controlled, setControlled] = createSignal<ReadonlyMap<string, ControlledTab>>(new Map());
  let version = 0;
  async function refresh() {
    const current = ++version;
    try {
      const {tabs} = await request<{tabs: ControlledTab[]}>('/browser-control/state', {});
      if (current === version) setControlled(new Map(tabs.map(tab => [tab.tabId, tab])));
    } catch {
      if (current === version) setControlled(new Map());
    }
  }
  const stop = subscribe(event => {if (event?.browserControl) void refresh();});
  // Also catch worker restarts, which drop every grant.
  const timer = setInterval(refresh, 10_000);
  void refresh();
  onCleanup(() => {stop(); clearInterval(timer);});
  return {
    get: (tabId: string) => controlled().get(tabId),
    release: (tabId: string) => request('/browser-control/release', {tabId}).finally(refresh),
  };
}
