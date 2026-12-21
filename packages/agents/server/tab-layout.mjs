import {randomUUID} from 'node:crypto';
import {z} from 'zod';

// Tab conversations read and change the split panes of their own tab stack.
// Layout state lives in the browser shell, so commands are queued here and the
// shell pulls them after a `{layoutHost: true}` event (as apps_preview does),
// executing them against its workspace controller (browser/ui/agent-layout.ts).
// Whiteboard conversations use whiteboard cards instead and get no tools here.

const reply = value => ({content: [{type: 'text', text: JSON.stringify(value)}]});
const pane = z.union([z.enum(['right', 'new', 'same']), z.number().int().min(0).max(31)]);
const schemas = {
  read_tab_layout: z.object({}).strict(),
  open_in_pane: z.object({url: z.string().min(1).max(8192), title: z.string().max(200).optional(), pane: pane.optional(), focus: z.boolean().optional()}).strict(),
  navigate_pane_tab: z.object({tabId: z.uuid(), url: z.string().min(1).max(8192)}).strict(),
  close_pane_tab: z.object({tabId: z.uuid()}).strict(),
};
const descriptions = {
  read_tab_layout: 'Read the split panes of the tab stack this conversation is in: panes left to right (index 0 is leftmost), their tabs with IDs, titles and URLs, which tab each pane shows, and which tab is this conversation. Call this again whenever a layout change is rejected because the layout changed.',
  open_in_pane: 'Open a web page (http/https; bare domains are accepted), about:blank, or a Hydra page (an installed app as hydra-app://<installationId>[/route], a whiteboard or a book) as a tab in this conversation’s stack. pane: "right" (default) uses the pane right of this conversation, creating it if there is none; "new" always inserts a new pane directly right of this conversation; "same" uses this conversation’s pane; a number is a pane index from read_tab_layout. The tab becomes its pane’s visible tab; focus: true also moves the user’s focus to it. Rejected if the layout changed since you last read it.',
  navigate_pane_tab: 'Load a different URL in a tab of this conversation’s stack (not the conversation itself). Web tabs stay web tabs and Hydra pages stay Hydra pages; open a new tab to switch kinds. Does not require a fresh layout read.',
  close_pane_tab: 'Close a tab in this conversation’s stack (not the conversation itself or the stack’s top tab). Its pane disappears when it was the last tab there. Rejected if the layout changed since you last read it.',
};
const tools = Object.entries(schemas).map(([name, schema]) => ({name, description: descriptions[name], inputSchema: z.toJSONSchema(schema),
  annotations: {readOnlyHint: name === 'read_tab_layout', destructiveHint: name === 'close_pane_tab', openWorldHint: false}}));
const guidance = 'Split panes: this conversation is open in a Hydra tab. Use open_in_pane to show pages and apps beside the conversation. When the user asks you to open a site, page or tab, open it with open_in_pane (default pane "right") rather than describing a link. After publishing an app with apps_apply, open it beside the conversation with open_in_pane({url: "hydra-app://<installationId>"}) unless it is already open in this stack. Changing panes (opening or closing tabs) is rejected if the layout changed since you last read it; then call read_tab_layout and decide again. The layout below is current as of this message and counts as a read.';

// Floating conversations (browser/ui/floating-windows.tsx) hover above the
// shell instead of sitting in a tab. Each turn tells them what the user sees and
// which tab, if any, the window is pinned to.
const floatingGuidance = 'Floating window: this conversation is a floating window over the Hydra browser, not a tab. The JSON below is what the user sees as of this message. pinnedTo is the tab the user pinned this window to (null when it floats over every tab); visibleTabs are the tabs shown in the panes, left to right, with focused marking the pane the user last used. When the user says "this page", "this site", "this app", "this board" or similar, they mean the pinned tab, or when unpinned, the focused visible tab. Page contents are not included: to read or operate a web page, use the browser toolset (browser_list_tabs, then browser_control_tab for a tab in the pinned stack or browser_request_tab for any other, which goes through this conversation’s approvals); for a whiteboard, use its boardId. Split-pane tools (open_in_pane, navigate_pane_tab, close_pane_tab) do not apply to floating windows.';

export function createLayoutHost(notify, {pickup = 10_000, total = 30_000} = {}) {
  const queue = [], waiting = new Map();
  return {
    send(command, timeouts = {}) {
      const id = randomUUID(), limits = {pickup, total, ...timeouts};
      return new Promise((resolve, reject) => {
        let pickupTimer;
        const finish = () => {clearTimeout(pickupTimer); clearTimeout(totalTimer); waiting.delete(id); const index = queue.findIndex(entry => entry.id === id); if (index >= 0) queue.splice(index, 1);};
        const totalTimer = setTimeout(() => {finish(); reject(new Error('Hydra’s window did not finish the tab layout change in time.'));}, limits.total);
        pickupTimer = setTimeout(() => {finish(); reject(new Error('No Hydra window is available to change tabs. Ask the user to open a Hydra window.'));}, limits.pickup);
        waiting.set(id, {resolve: value => {finish(); resolve(value);}, reject: error => {finish(); reject(error);}, picked: () => {clearTimeout(pickupTimer);}});
        queue.push({id, command});
        try {notify({layoutHost: true});} catch (error) {waiting.get(id)?.reject(error);}
      });
    },
    request({path, body}) {
      if (path === '/layout-host/next') {
        const commands = queue.splice(0);
        for (const {id} of commands) waiting.get(id)?.picked();
        return commands;
      }
      if (path === '/layout-host/result') {
        const input = z.object({id: z.uuid(), result: z.unknown().optional(), error: z.string().max(4000).optional()}).strict().parse(body);
        const entry = waiting.get(input.id);
        if (entry) input.error !== undefined ? entry.reject(new Error(input.error)) : entry.resolve(input.result ?? null);
        return null;
      }
      throw new Error('Unknown layout host request.');
    },
  };
}

export function createTabLayout(host) {
  // The structural fingerprint each conversation last saw, from a read or its own change.
  const seen = new Map();
  // Conversations whose last read found them floating rather than in a tab.
  const floating = new Set();
  const remember = (sessionId, layout) => {
    if (layout?.fingerprint) seen.set(sessionId, layout.fingerprint);
    if (layout?.floating) floating.add(sessionId); else if (layout) floating.delete(sessionId);
    return layout;
  };
  return {
    manifest: {id: 'hydra.tab-layout', version: '1.0.0', apiVersion: 1, name: 'Tab layout', capabilities: ['Read and change the split panes beside a tab conversation']},
    context(sessionId, signal, runtime = {}) {
      if (runtime.binding) return undefined;
      const send = (command, timeouts) => {signal?.throwIfAborted(); return host.send({sessionId, ...command}, timeouts);};
      const expected = () => {
        if (floating.has(sessionId)) throw new Error('This conversation is a floating window, not a tab, so it has no split panes to change. Use the browser toolset to operate web tabs, or ask the user to open the conversation as a tab.');
        const value = seen.get(sessionId);
        if (!value) throw new Error('Read the current split-pane layout with read_tab_layout first.');
        return value;
      };
      return {
        tools,
        // Each turn starts with the current layout, which counts as a read.
        async briefing() {
          try {
            const layout = remember(sessionId, await send({type: 'read'}, {pickup: 2_000, total: 5_000}));
            return (layout?.floating ? floatingGuidance : guidance) + '\n' + JSON.stringify(layout);
          }
          catch {return '';}
        },
        async call(name, value) {
          const schema = schemas[name];
          if (!schema) throw new Error('Unknown tab layout tool.');
          const input = schema.parse(value ?? {});
          if (name === 'read_tab_layout') return reply(remember(sessionId, await send({type: 'read'})));
          if (name === 'navigate_pane_tab') {const result = await send({type: 'navigate', ...input}); return reply(result);}
          const result = await send({type: name === 'open_in_pane' ? 'open' : 'close', expected: expected(), ...input,
            ...(typeof input.pane === 'number' ? {pane: {index: input.pane}} : {})});
          remember(sessionId, result.layout);
          return reply(result);
        },
      };
    },
  };
}
