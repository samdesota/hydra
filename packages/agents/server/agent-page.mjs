import {randomUUID} from 'node:crypto';
import {z} from 'zod';

// Conversation pages (browser/ui/agent-page.tsx) run in their own WebUI origin,
// apart from the shell, so they cannot share its storage or channels. They
// reach the shell through this worker instead:
// - theme: the shell publishes its resolved theme and workspace hue; pages read
//   the latest on load and follow `{agentPageTheme}` events.
// - open and flush: queued on the layout host, so exactly one Hydra window
//   (whichever picks the command up) acts on them.
// - events: `{agentPageEvents: {sessionId}}` tells pages a session has new
//   events (worker.mjs); `ping` echoes `{agentPagePing}` to confirm delivery.
// Worker requests are answered one at a time, and the shell answers queued
// commands with requests of its own, so nothing here waits for the shell.
const theme = z.object({theme: z.enum(['light', 'dark']), hue: z.number().int().min(0).max(359)}).strict();
const open = z.object({from: z.uuid(), id: z.uuid()}).strict();
const ticket = z.object({ticket: z.uuid()}).strict();

export function createAgentPage(host, notify) {
  let current = null;
  // Flush tickets: false while the shell is still saving, true once done.
  const flushes = new Map();
  return {
    request({path, body}) {
      if (path === '/agent-page/theme') {
        if (body === undefined) return current;
        current = theme.parse(body);
        notify({agentPageTheme: current});
        return current;
      }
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
