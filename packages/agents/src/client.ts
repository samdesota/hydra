import type {AgentEvent} from './types';
export interface AgentTransport {
  request<T>(path: string, body?: unknown): Promise<T>;
}
let transport: AgentTransport | undefined;
export function configureAgentTransport(value: AgentTransport) {transport = value;}
export async function api<T>(path: string, body?: unknown): Promise<T> {
  if (!transport) throw new Error('The browser agent worker is unavailable.');
  return transport.request<T>(path, body);
}
export async function watch(id: string, after: number, signal: AbortSignal, receive: (event: AgentEvent) => void) {
  while (!signal.aborted) {
    const events = await api<AgentEvent[]>(`/sessions/${id}/events?after=${after}`);
    if (signal.aborted) return;
    for (const event of events) {receive(event); after = event.sequence;}
    if (events.length < 100) await new Promise<void>(resolve => {
      const done = () => {clearTimeout(timer); signal.removeEventListener('abort', done); resolve();};
      const timer = setTimeout(done, 150); signal.addEventListener('abort', done, {once: true});
      if (signal.aborted) done();
    });
  }
}
export function browserAgentTransport(send: (message: string) => Promise<string>, supported: boolean): AgentTransport {
  return {async request<T>(path: string, body?: unknown) {
    // Unknown chrome.send messages abort Chromium; never probe by sending one.
    if (!supported) throw new Error("This Chromium build does not support agent sessions. Rebuild Hydra’s native browser from this worktree and restart it.");
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let response;
    try {response = JSON.parse(await Promise.race([send(JSON.stringify({path, body})), new Promise<string>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('The browser agent worker did not respond. Rebuild and restart Hydra to load the native bridge.')), 35000);
    })]));} finally {clearTimeout(timeout);}
    if (response.error) throw new Error(response.error);
    return response.result as T;
  }};
}
