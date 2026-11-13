import {streamTerminal} from './terminal-stream.mjs';
import {WebSocketServer, WebSocket} from 'ws';

export async function sessionRequest(req, res, service, token, pathname) {
  if (!pathname.startsWith('/api/sessions')) return false;
  res.setHeader('Content-Type', 'application/json');
  if (req.headers['x-factory-token'] !== token) {res.writeHead(401).end(JSON.stringify({error: 'Refresh Factory to reconnect.'})); return true;}
  try {
    if (req.method !== 'POST') {res.writeHead(405).end('{}'); return true;}
    let body = '', size = 0;
    for await (const chunk of req) {size += chunk.length; if (size > 128 * 1024) throw new Error('Request too large.'); body += chunk;}
    if (pathname === '/api/sessions') res.end(JSON.stringify(await service.start(JSON.parse(body))));
    else if (/^\/api\/sessions\/[^/]+\/implement$/.test(pathname)) {
      const {requestId, instructions} = JSON.parse(body);
      res.end(JSON.stringify(await service.implement(pathname.split('/')[3], requestId, instructions)));
    }
    else if (/^\/api\/sessions\/[^/]+\/resume$/.test(pathname)) res.end(JSON.stringify(await service.resume(pathname.split('/')[3])));
    else if (/^\/api\/sessions\/[^/]+\/stop$/.test(pathname)) {await service.stop(pathname.split('/')[3]); res.end('{}');}
    else res.writeHead(404).end('{}');
  } catch (error) {res.writeHead(400).end(JSON.stringify({error: error.message}));}
  return true;
}

export function attachSessionSockets(server, service, token) {
  const sockets = new WebSocketServer({noServer: true, maxPayload: 128 * 1024, perMessageDeflate: false});
  server.on('upgrade', (req, socket, head) => {
    const hosts = [`127.0.0.1:${req.socket.localPort}`, `localhost:${req.socket.localPort}`];
    const url = new URL(req.url, 'http://localhost');
    const match = url.pathname.match(/^\/api\/sessions\/([0-9a-f-]{36})\/terminal$/);
    if (!hosts.includes(req.headers.host) || !hosts.some(host => req.headers.origin === `http://${host}`) || !match) {socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return;}
    sockets.handleUpgrade(req, socket, head, ws => {
      let authenticated = false, attaching = false, detach, stream;
      const timer = setTimeout(() => ws.close(1008, 'Authentication required'), 5000);
      const send = message => {if (ws.readyState === WebSocket.OPEN) {if (ws.bufferedAmount > 8 * 1024 * 1024) ws.close(1013, 'Reconnect to recover output'); else ws.send(JSON.stringify(message));}};
      ws.on('error', () => {});
      ws.on('close', () => {clearTimeout(timer); detach?.();});
      ws.on('message', async bytes => {
        try {
          const message = JSON.parse(bytes.toString());
          if (!authenticated) {
            if (attaching || message.type !== 'auth' || message.token !== token) {ws.close(1008, 'Invalid credentials'); return;}
            attaching = true;
            const source = await service.openTerminal(match[1], () => stream?.pump());
            detach = source.close;
            if (ws.readyState !== WebSocket.OPEN) {detach(); return;}
            authenticated = true; clearTimeout(timer);
            const created = await streamTerminal(source, send, message.offset);
            if (ws.readyState !== WebSocket.OPEN) return;
            stream = created; stream.pump(); return;
          }
          if (message.type === 'ack') stream.ack(message.offset);
          else if (message.type === 'input') service.input(match[1], message.data);
          else if (message.type === 'resize') service.resize(match[1], message.cols, message.rows);
          else ws.close(1008, 'Unknown message');
        } catch {ws.close(1008, 'Invalid session message');}
      });
    });
  });
  return () => {for (const ws of sockets.clients) ws.terminate(); sockets.close();};
}
