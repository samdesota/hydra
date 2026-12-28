import {agentIdFromUrl} from '../../agents/src/tabs';

export interface AgentPageThemes {theme: 'light' | 'dark'; hue: number; pages: string[]}
/** Addresses of the conversation pages among these URLs, in a stable order. */
export const agentPages = (urls: string[]) =>
  [...new Set(urls.map(url => url.replace(/#.*$/, '')).filter(url => agentIdFromUrl(url)))].sort();

/**
 * Sends a window's theme for the conversation pages it holds to the agent
 * worker. The window's state refreshes every second or so; only changes are
 * sent. A failed send is retried, and `resend` restores a restarted worker.
 */
export function createAgentThemePublisher(send: (value: AgentPageThemes) => Promise<unknown>, retry = 2000) {
  let value: AgentPageThemes | undefined, sent = '', timer: ReturnType<typeof setTimeout> | undefined, disposed = false;
  function publish() {
    clearTimeout(timer); timer = undefined;
    if (!value || disposed) return;
    const key = sent = JSON.stringify(value);
    send(value).catch(() => {if (sent === key) resend();});
  }
  function resend() {
    if (!disposed) timer ??= setTimeout(publish, retry);
  }
  return {
    update(next: AgentPageThemes) {value = next; if (JSON.stringify(next) !== sent) publish();},
    resend,
    dispose() {disposed = true; clearTimeout(timer);},
  };
}
