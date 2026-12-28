import {randomUUID} from 'node:crypto';
import {z} from 'zod';

// Conversation pages (browser/ui/agent-page.tsx) run in their own WebUI origin,
// apart from the shell, so they cannot share its storage or channels. They
// reach the shell through this worker instead:
// - theme: each window publishes its resolved theme and workspace hue for the
//   pages it holds, by address, so windows on different workspaces do not
//   recolor each other's pages. A page reads its own on load (`page-theme`) and
//   follows `{agentPageTheme: {pages, …}}` events that list it.
// - open and flush: queued on the layout host, so exactly one Hydra window
//   (whichever picks the command up) acts on them.
// - events: `{agentPageEvents: {sessionId}}` tells pages a session has new
//   events (worker.mjs); `ping` echoes `{agentPagePing}` to confirm delivery.
// Worker requests are answered one at a time, and the shell answers queued
// commands with requests of its own, so nothing here waits for the shell.
const theme = z.object({theme: z.enum(['light', 'dark']), hue: z.number().int().min(0).max(359), pages: z.array(z.string().max(500)).max(2000)}).strict();
const pageTheme = z.object({page: z.string().max(500)}).strict();
const open = z.object({from: z.uuid(), id: z.uuid()}).strict();
const ticket = z.object({ticket: z.uuid()}).strict();

export function createAgentPage(host, notify) {
  // The latest theme from any window, for pages no window has listed yet.
  let latest = null;
  const themes = new Map();
  // Flush tickets: false while the shell is still saving, true once done.
  const flushes = new Map();
  return {
    request({path, body}) {
      if (path === '/agent-page/theme') {
        const {pages, ...value} = theme.parse(body);
        latest = value;
        const changed = pages.filter(page => {
          const before = themes.get(page);
          return before?.theme !== value.theme || before.hue !== value.hue;
        });
        for (const page of changed) themes.set(page, value);
        if (changed.length) notify({agentPageTheme: {...value, pages: changed}});
        return null;
      }
      if (path === '/agent-page/page-theme') return themes.get(pageTheme.parse(body).page) ?? latest;
      if (path === '/agent-page/open') {
        const input = open.parse(body);
        host.send({type: 'pageOpen', sessionId: input.from, id: input.id}, {pickup: 5000, total: 15_000}).catch(() => {});
        return null;
      }
      if (path === '/agent-page/flush') {
        // Unsaved whiteboard edits reach the worker before a turn reads the
        // board. Without a window there are none to wait for.
        const id = randomUUID();
        flushes.set(id, false);
        const done = () => {flushes.set(id, true); setTimeout(() => flushes.delete(id), 30_000).unref?.();};
        host.send({type: 'pageFlush', sessionId: ''}, {pickup: 1500, total: 5000}).then(done, done);
        return {ticket: id};
      }
      if (path === '/agent-page/flushed') return flushes.get(ticket.parse(body).ticket) ?? true;
      // Pages confirm that pushed events reach them before relying on them; a
      // browser without the event bridge never delivers the echo.
      if (path === '/agent-page/ping') {
        notify({agentPagePing: ticket.parse(body).ticket});
        return null;
      }
      throw new Error('Unknown agent page request.');
    },
  };
}
