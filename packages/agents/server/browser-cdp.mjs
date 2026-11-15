import net from 'node:net';

// The worker's browser-wide Chrome DevTools Protocol connection. Hydra passes
// one end of a private socket as HYDRA_CDP_FD (see agent_devtools.h); messages
// are NUL-terminated JSON, like --remote-debugging-pipe. There is no port.
// Agents never see this connection directly: browser-relay.mjs scopes it.

export class CdpError extends Error {
  constructor(error) {super(error?.message || 'DevTools request failed'); this.cdp = {code: error?.code ?? -32000, message: this.message, ...(error?.data ? {data: error.data} : {})};}
}

export function cdpConnection(write) {
  let next = 0, closed;
  const pending = new Map(), listeners = new Set();
  return {
    send(method, params = {}, sessionId) {
      if (closed) return Promise.reject(new Error(closed));
      const id = ++next;
      return new Promise((resolve, reject) => {
        // A wedged browser must surface as an error, not hang an agent turn.
        const timer = setTimeout(() => {pending.delete(id); reject(new Error(`Hydra did not answer ${method} in time.`));}, 60_000);
        pending.set(id, {resolve: value => {clearTimeout(timer); resolve(value);}, reject: error => {clearTimeout(timer); reject(error);}});
        try {write(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));}
        catch (error) {pending.delete(id); reject(error);}
      });
    },
    /** Events (and responses to nobody); the listener sees every message without an id. */
    on(listener) {listeners.add(listener); return () => listeners.delete(listener);},
    receive(text) {
      let message;
      try {message = JSON.parse(text);} catch {return;}
      if (message.id !== undefined) {
        const entry = pending.get(message.id);
        if (!entry) return;
        pending.delete(message.id);
        if (message.error) entry.reject(new CdpError(message.error)); else entry.resolve(message.result ?? {});
        return;
      }
      for (const listener of listeners) {try {listener(message);} catch (error) {console.error('DevTools listener failed', error);}}
    },
    close(reason = 'Hydra’s DevTools connection closed.') {
      if (closed) return;
      closed = reason;
      for (const {reject} of pending.values()) reject(new Error(reason));
      pending.clear();
      for (const listener of listeners) {try {listener({method: 'Hydra.closed'});} catch {}}
    },
    get closed() {return !!closed;},
  };
}

export function openCdpSocket(fd) {
  const socket = new net.Socket({fd, readable: true, writable: true});
  const connection = cdpConnection(message => socket.write(message + '\0'));
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {connection.receive(buffer.slice(0, end)); buffer = buffer.slice(end + 1);}
  });
  socket.on('error', () => connection.close());
  socket.on('close', () => connection.close());
  // The worker must still exit when only this socket remains open.
  socket.unref();
  return Object.assign(connection, {destroy() {socket.destroy(); connection.close();}});
}
