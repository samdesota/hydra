// Nonzero debug ports do not write DevToolsActivePort. Ask the live browser for
// its current WebSocket endpoint instead of trusting a stale profile file.
export async function devtoolsEndpoint(port = process.env.HYDRA_DEBUG_PORT ?? '9222') {
  if (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('HYDRA_DEBUG_PORT must be an integer from 1 to 65535');
  }
  const origin = `http://127.0.0.1:${Number(port)}`;
  const response = await fetch(`${origin}/json/version`, {signal: AbortSignal.timeout(5000)});
  if (!response.ok) throw new Error(`DevTools discovery failed: HTTP ${response.status}`);
  const {webSocketDebuggerUrl} = await response.json();
  if (typeof webSocketDebuggerUrl !== 'string') throw new Error('No browser DevTools endpoint returned');
  const endpoint = new URL(webSocketDebuggerUrl);
  if (endpoint.protocol !== 'ws:' || endpoint.hostname !== '127.0.0.1' ||
      endpoint.host !== new URL(origin).host || !endpoint.pathname.startsWith('/devtools/browser/')) {
    throw new Error('Unexpected browser DevTools endpoint');
  }
  return webSocketDebuggerUrl;
}
