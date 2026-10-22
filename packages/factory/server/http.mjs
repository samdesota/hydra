import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createNodeGatewayHttpHandler} from '@438d/hyapp/node';
import {actionRequest} from './actions.mjs';
import {reviewRequest} from './review-http.mjs';
import {sessionRequest, attachSessionSockets} from './session-http.mjs';
import {reads} from '../src/model.ts';
import {output, repoRoot} from './paths.mjs';

export function createFactoryServer(store, {captureService, sessionService, reviewService, actionService} = {}) {
  const token = randomUUID();
  const gateway = createNodeGatewayHttpHandler({gateway: store.gateway, reads, maxBodyBytes: 128 * 1024,
    principal(req) {
      if (req.headers['x-factory-token'] !== token) throw new Error('Refresh Factory to reconnect.');
      return {scope: 'local'};
    }, onError: error => console.error('Factory:', error.message),
  });
  const assets = {'/': ['index.html', 'text/html'], '/main.js': ['main.js', 'text/javascript'], '/main.css': ['main.css', 'text/css']};
  const server = createServer(async (req, res) => {
    try {
      const port = req.socket.localPort;
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      const shell = req.headers.origin === 'chrome://webui-browser';
      if (!hosts.includes(req.headers.host) || (!shell && ((req.headers.origin && !hosts.some(host => req.headers.origin === `http://${host}`)) || req.headers['sec-fetch-site'] === 'cross-site'))) {
        res.writeHead(403).end('Local requests only'); return;
      }
      if (shell) {
        res.setHeader('Access-Control-Allow-Origin', 'chrome://webui-browser');
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Factory-Token');
        if (req.method === 'OPTIONS') {res.writeHead(204).end(); return;}
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      const pathname = new URL(req.url, 'http://localhost').pathname;
      if (pathname === '/api/config' && req.method === 'GET') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({token, repository: repoRoot})); return;
      }
      if (captureService && pathname.startsWith('/api/screenshots/') && req.method === 'GET') {
        try {res.setHeader('Content-Type', 'image/png'); res.end(await captureService.image(pathname.split('/').pop()));}
        catch {res.writeHead(404).end('Screenshot not found');}
        return;
      }
      if (captureService && ['/api/capture', '/api/capture/task'].includes(pathname) && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json');
        if (req.headers['x-factory-token'] !== token) {res.writeHead(401).end(JSON.stringify({error: 'Refresh Factory to reconnect.'})); return;}
        try {
          let input;
          if (pathname.endsWith('/task')) {
            const chunks = []; let size = 0;
            for await (const chunk of req) {
              size += chunk.length;
              if (size > 32 * 1024) {res.writeHead(413).end(JSON.stringify({error: 'Request is too large.'})); return;}
              chunks.push(chunk);
            }
            input = JSON.parse(Buffer.concat(chunks).toString());
          }
          res.end(JSON.stringify(pathname.endsWith('/task') ? await captureService.create(input) : await captureService.screenshot()));
        } catch (error) {res.writeHead(400).end(JSON.stringify({error: error.message}));}
        return;
      }
      if (actionService && await actionRequest(req, res, actionService, token, pathname)) return;
      if (reviewService && await reviewRequest(req, res, reviewService, token, pathname)) return;
      if (sessionService && await sessionRequest(req, res, sessionService, token, pathname)) return;
      if (await gateway(req, res)) return;
      if (req.method === 'GET' && assets[pathname]) {
        const [file, type] = assets[pathname];
        res.setHeader('Content-Type', type + '; charset=utf-8');
        res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'");
        res.end(await readFile(path.join(output, file))); return;
      }
      res.writeHead(404).end('Not found');
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.writeHead(500);
      res.end('Factory could not complete the request.');
    }
  });
  const disconnect = sessionService ? attachSessionSockets(server, sessionService, token) : () => {};
  server.disconnectTerminals = disconnect;
  return server;
}
