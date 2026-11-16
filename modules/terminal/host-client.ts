// Connects this module's server code (running in Hydra's worker) to the
// terminal host, starting it when needed and replacing it when its version
// differs from the one this module was built with.
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, unlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {HOST_VERSION} from './host.ts';

export type HostConnection = {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  onEvent(listener: (event: any) => void): void;
  onClose(listener: () => void): void;
  close(): void;
  readonly closed: boolean;
};

// Unix socket paths are limited to ~104 bytes, so the socket lives in a short
// per-user folder, named per installation (and so per profile).
export function hostAddress(installationId: string, home = os.homedir()) {
  const key = createHash('sha256').update(installationId).digest('hex').slice(0, 16);
  return path.join(home, '.hydra', 'terminals', `${key}.sock`);
}

export function connect(address: string): Promise<HostConnection> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(address);
    const pending = new Map<number, {resolve: (value: any) => void; reject: (error: Error) => void}>();
    const events = new Set<(event: any) => void>(), closers = new Set<() => void>();
    let buffer = '', next = 1, closed = false, connected = false;
    socket.setEncoding('utf8');
    const connection: HostConnection = {
      request(method, params = {}) {
        if (closed) return Promise.reject(new Error('Terminal host connection closed'));
        const id = next++;
        return new Promise((resolve, reject) => {pending.set(id, {resolve, reject}); socket.write(JSON.stringify({id, method, params}) + '\n');});
      },
      onEvent(listener) {events.add(listener);},
      onClose(listener) {if (closed) listener(); else closers.add(listener);},
      close() {socket.destroy();},
      get closed() {return closed;},
    };
    socket.once('connect', () => {connected = true; resolve(connection);});
    socket.on('error', error => {if (!connected) reject(error);});
    socket.on('close', () => {
      closed = true;
      for (const entry of pending.values()) entry.reject(new Error('Terminal host connection closed'));
      pending.clear();
      for (const listener of closers) listener();
    });
    socket.on('data', chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const message = JSON.parse(buffer.slice(0, index)); buffer = buffer.slice(index + 1);
        if (message.event) {for (const listener of events) listener(message); continue;}
        const entry = pending.get(message.id); pending.delete(message.id);
        if (message.error !== undefined) entry?.reject(new Error(message.error)); else entry?.resolve(message.result);
      }
    });
  });
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const unreachable = (error: any) => ['ENOENT', 'ECONNREFUSED', 'ENOTSOCK'].includes(error?.code);

// `launch` starts a detached host listening at `address`.
export function createHostClient(address: string, launch: (address: string) => void, version = HOST_VERSION) {
  let ready: Promise<void> | undefined;
  async function reachable() {
    try {return await connect(address);}
    catch (error) {if (unreachable(error)) return undefined; throw error;}
  }
  async function startHost() {
    await mkdir(path.dirname(address), {recursive: true, mode: 0o700});
    await unlink(address).catch(() => {}); // a stale socket from a host that died
    launch(address);
    for (let attempt = 0; attempt < 100; attempt++) {
      const connection = await reachable();
      if (connection) {connection.close(); return;}
      await wait(50);
    }
    throw new Error('The terminal host did not start.');
  }
  async function ensure() {
    const connection = await reachable();
    if (!connection) return startHost();
    try {
      const hello = await connection.request<{version: number}>('hello');
      if (hello.version === version) return;
      // A different host version: end its terminals and start ours.
      await connection.request('shutdown').catch(() => {});
      await new Promise<void>(resolve => connection.onClose(resolve));
      for (let attempt = 0; attempt < 40 && await reachable().then(other => {other?.close(); return !!other;}); attempt++) await wait(50);
    } finally {connection.close();}
    return startHost();
  }
  return {
    // A connection to a running host of the right version.
    async open(): Promise<HostConnection> {
      ready ??= ensure().catch(error => {ready = undefined; throw error;});
      await ready;
      try {return await connect(address);}
      catch (error) {
        if (!unreachable(error)) throw error;
        ready = undefined; // the host exited since; start it again
        ready = ensure().catch(failure => {ready = undefined; throw failure;});
        await ready;
        return connect(address);
      }
    },
    // Ends every terminal, if a host is running. Never starts one.
    async shutdown() {
      const connection = await reachable(); if (!connection) return;
      try {await connection.request('shutdown'); await new Promise<void>(resolve => connection.onClose(resolve));}
      finally {connection.close(); ready = undefined;}
    },
  };
}

// Starts this bundle as a detached host process. It outlives Hydra's worker.
export function launchHost(entry: string, address: string) {
  const child = spawn(process.execPath, [entry, '--hydra-terminal-host', address], {detached: true, stdio: 'ignore', cwd: os.homedir(), env: process.env});
  child.unref();
}
