import {createSignal, onCleanup} from 'solid-js';
import {agentIdFromUrl} from '../../agents/src/tabs';
import {appIdFromUrl, appRoute, parseAppUrl} from '../../app-kit/src/tabs';
import {agentTabTarget} from './agent-layout';
import type {SavedTab, Workspace} from './model';
import type {AppFrameControl} from '../../app-kit/src/frame';
import type {FloatingWindow} from './floating-model';
import {stackPanes, type PanePlacement} from './panes';

// Agents operate web tabs the user lets them control (packages/agents/server/
// browser-control.mjs). The worker asks the shell, over the same queue as tab
// layout commands, to describe tabs, ask the user for permission, load tabs
// and open new ones. The shell shows which tabs are controlled and can stop it.
// App tabs (hydra-app://) render inside the shell, not as browser pages, so
// the worker drives them through `browserApp`: in-app actions over the app
// frame's host channel, in-app navigation, and the frame's on-screen bounds.

export type BrowserCommand =
  | {type: 'browserTabs'; sessionId: string}
  | {type: 'browserTab'; sessionId: string; tabId: string}
  | {type: 'browserPermission'; sessionId: string; tabId: string; agent: string; previous?: string}
  | {type: 'browserLoad'; sessionId: string; tabId: string}
  | {type: 'browserOpen'; sessionId: string; url: string}
  | {type: 'browserApp'; sessionId: string; tabId: string; action: AppTabAction};
export type AppTabAction = {type: 'act'; act: unknown} | {type: 'navigate'; route: string} | {type: 'frame'} | {type: 'info'};
export const isBrowserCommand = (command: {type: string}): command is BrowserCommand => command.type.startsWith('browser');

export const controllableUrl = (url: string) => /^(https?:|about:blank$)/.test(url);

export interface PermissionRequest {agent: string; previous?: string; tab: {title: string; url: string}}

/**
 * Shell dialog for models whose runtime has no approvals (open models); Codex and
 * Claude ask in the conversation. One question at a time; later requests wait.
 */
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

/** The shell's running app views for app tabs. */
export interface AppTabs {
  /** Starts the tab's app view if it is not running and returns its control once the app is connected. */
  control(tabId: string): Promise<AppFrameControl>;
  navigate(tabId: string, route: string): Promise<void>;
}

/** Window identity, so the worker can find this shell among its DevTools targets. */
export function shellToken() {
  return document.documentElement.dataset.hydraShell ||= crypto.randomUUID();
}

/** Whiteboard browser cards: each owns a live page whose tab ID is the card ID. */
export interface BoardPages {
  boards(): readonly {title: string; cards: readonly {id: string; kind: string; content: string; sessionId?: string}[]}[];
  /** Loads the card's page if it is not running; the page need not be on screen. */
  load(cardId: string, url: string): Promise<void>;
}

interface Controller {
  ensureVisibleTabs(ids: string[]): Promise<void>;
  openInPane(url: string, title: string, sourceId: string, placement?: PanePlacement, options?: {focus?: boolean}): Promise<SavedTab | undefined>;
}

const isAppTab = (url: string) => !!appIdFromUrl(url);

export function agentBrowserCommands(controller: Controller, tabs: () => SavedTab[], workspaces: () => Workspace[], ask: (request: PermissionRequest) => Promise<boolean>, apps?: AppTabs,
  floating: () => FloatingWindow[] = () => [], pages?: BoardPages) {
  const conversation = (sessionId: string) => tabs().find(tab => agentIdFromUrl(tab.url) === sessionId);
  const stack = (sessionId: string) => {
    // A floating conversation pinned to a tab works beside that tab's stack.
    const pinned = floating().find(row => agentIdFromUrl(row.url) === sessionId)?.pinnedTabId;
    const self = conversation(sessionId) || tabs().find(tab => tab.id === pinned);
    return new Set(self ? stackPanes(tabs(), self.id).flatMap(pane => pane.tabs.map(tab => tab.id)) : []);
  };
  const describe = (tab: SavedTab, members: Set<string>) => ({id: tab.id, title: tab.title, url: tab.url,
    workspace: workspaces().find(row => row.id === tab.workspaceId)?.name || '', inStack: members.has(tab.id),
    ...(isAppTab(tab.url) ? {kind: 'app', installationId: appIdFromUrl(tab.url)} : {})});
  // Cards on the conversation's own board count as beside it, like its tab stack.
  const describeCard = (board: ReturnType<BoardPages['boards']>[number], card: {id: string; content: string}, sessionId: string) => ({
    id: card.id, title: URL.parse(card.content)?.hostname || card.content, url: card.content, whiteboard: board.title, kind: 'whiteboard-card',
    inStack: board.cards.some(row => row.kind === 'conversation' && row.sessionId === sessionId)});
  const findCard = (id: string) => {
    for (const board of pages?.boards() || []) {
      const card = board.cards.find(row => row.id === id && row.kind === 'browser');
      if (card) return {board, card};
    }
  };
  const describeId = (id: string, sessionId: string) => {
    const found = findCard(id);
    return found ? describeCard(found.board, found.card, sessionId) : describe(find(id), stack(sessionId));
  };
  const find = (id: string) => {
    const tab = tabs().find(row => row.id === id);
    if (!tab) throw new Error('That tab no longer exists. Call browser_list_tabs for current tabs.');
    return tab;
  };
  return async function run(command: BrowserCommand) {
    if (command.type === 'browserTabs') {
      const members = stack(command.sessionId);
      const cards = (pages?.boards() || []).flatMap(board => board.cards.filter(card => card.kind === 'browser' && controllableUrl(card.content))
        .map(card => describeCard(board, card, command.sessionId))).filter(card => card.inStack);
      return {tabs: [...cards, ...tabs().filter(tab => controllableUrl(tab.url) || (apps && isAppTab(tab.url))).map(tab => describe(tab, members))].slice(0, 300)};
    }
    if (command.type === 'browserTab') return describeId(command.tabId, command.sessionId);
    if (command.type === 'browserPermission') {
      const tab = describeId(command.tabId, command.sessionId);
      return {allowed: await ask({agent: command.agent, previous: command.previous, tab: {title: tab.title || 'Untitled tab', url: tab.url}})};
    }
    if (command.type === 'browserLoad') {
      const card = findCard(command.tabId)?.card;
      if (card) {
        if (!controllableUrl(card.content)) throw new Error('Only web pages and app tabs can be controlled.');
        await pages!.load(card.id, card.content);
        return {};
      }
      const url = find(command.tabId).url;
      if (apps && isAppTab(url)) {await apps.control(command.tabId); return {};}
      if (!controllableUrl(url)) throw new Error('Only web pages and app tabs can be controlled.');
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
    if (command.type === 'browserApp') {
      const tab = find(command.tabId);
      if (!apps || !isAppTab(tab.url)) throw new Error('That tab is no longer an app tab.');
      const action = command.action;
      if (action.type === 'navigate') {
        const route = appRoute(action.route);
        if (!route) throw new Error('Give an in-app route such as /notes/42.');
        await apps.navigate(command.tabId, route);
        return {route};
      }
      const control = await apps.control(command.tabId);
      const route = () => parseAppUrl(find(command.tabId).url)?.route || '/';
      if (action.type === 'info') return {title: tab.title, route: route()};
      if (action.type === 'frame') {
        const frame = control.frame();
        const rect = frame?.getBoundingClientRect();
        const visible = !!frame && !!rect && rect.width > 0 && rect.height > 0 && frame.checkVisibility({visibilityProperty: true} as CheckVisibilityOptions);
        return {shell: shellToken(), visible, route: route(), ...(rect ? {rect: {x: rect.x, y: rect.y, width: rect.width, height: rect.height}} : {})};
      }
      return {result: await control.act(action.act), route: route()};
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
