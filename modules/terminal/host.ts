// The terminal host: one detached process per Hydra profile that owns every
// PTY. Hydra's worker (and so this module's server code) can restart or be
// updated without ending shells; they end only when the host itself is replaced
// because HOST_VERSION changed, or when the module is uninstalled.
//
// Protocol: newline-delimited JSON over a private Unix socket. Requests are
// `{id, method, params}` and get `{id, result}` or `{id, error}`. A connection
// that calls `watch` then also receives `{event, ...}` messages for one terminal.
import net from 'node:net';
import {chmod, stat, unlink} from 'node:fs/promises';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import headless from '@xterm/headless';
import serialize from '@xterm/addon-serialize';

// Bump when the host's behaviour or protocol changes. Updating the module with
// the same HOST_VERSION keeps terminals running; a new version replaces the host.
// 2: hosts started by a Hydra that set LSFileQuarantineEnabled stay quarantined,
// as does everything their shells write, so they must be replaced.
export const HOST_VERSION = 2;
// Raw output retained for reattaching views (UTF-16 units); older output is
// only available through the rendered snapshot.
export const LOG_LIMIT = 1_000_000;
// A view further behind than this gets a snapshot rather than a replay.
export const REPLAY_LIMIT = 256 * 1024;
const SCROLLBACK = 2000;
const IDLE_EXIT_MS = 30 * 60 * 1000;

type Pty = {pid: number; process: string; onData(listener: (data: string) => void): unknown; onExit(listener: (event: {exitCode: number}) => void): unknown; write(data: string): void; resize(cols: number, rows: number): void; kill(signal?: string): void};
export type Spawn = (file: string, args: string[], options: {name: string; cols: number; rows: number; cwd: string; env: Record<string, string>}) => Pty;
type Session = {
  id: string; pty?: Pty; cwd: string; cols: number; rows: number; createdAt: number;
  log: string; base: number; running: boolean; exitCode: number | null;
  mirror: InstanceType<typeof headless.Terminal>; serializer: InstanceType<typeof serialize.SerializeAddon>;
  watchers: Set<net.Socket>;
};

// node-pty 1.1's macOS prebuilt spawn-helper can ship without its executable bit.
async function prepareSpawnHelper() {
  if (process.platform !== 'darwin') return;
  const root = path.dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
  for (const directory of ['build/Release', `prebuilds/darwin-${process.arch}`]) {
    const file = path.join(root, directory, 'spawn-helper');
    const info = await stat(file).catch(() => undefined);
    if (info && !(info.mode & 0o100)) await chmod(file, info.mode | 0o755);
  }
}

// Shells should not inherit Hydra's private worker plumbing.
export function shellEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || key.startsWith('HYDRA_') || key.startsWith('npm_') || key === 'NODE_OPTIONS' || key === 'ELECTRON_RUN_AS_NODE') continue;
    env[key] = value;
  }
  return {...env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Hydra'};
}

export async function runHost(address: string, options: {spawn?: Spawn; shell?: string; idleExitMs?: number; onShutdown?: () => void} = {}) {
  let spawnPty = options.spawn;
  if (!spawnPty) {
    await prepareSpawnHelper();
    const pty = await import('node-pty');
    spawnPty = pty.spawn as unknown as Spawn;
  }
  const shell = options.shell ?? process.env.SHELL ?? '/bin/zsh';
  const sessions = new Map<string, Session>();
  const connections = new Set<net.Socket>();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const send = (socket: net.Socket, message: unknown) => {
    if (socket.destroyed) return;
    // A viewer that stops reading is dropped; it reattaches from its offset.
    if (socket.writableLength > 8 * 1024 * 1024) {socket.destroy(); return;}
    socket.write(JSON.stringify(message) + '\n');
  };
  const end = (session: Session) => session.base + session.log.length;
  const summary = (session: Session) => ({
    id: session.id, title: (session.running && session.pty?.process) || path.basename(shell), cwd: session.cwd,
    running: session.running, exitCode: session.exitCode, createdAt: session.createdAt, viewers: session.watchers.size,
  });
  function idle() {
    clearTimeout(idleTimer);
    const limit = options.idleExitMs ?? IDLE_EXIT_MS;
    if (!sessions.size && !connections.size && limit > 0) idleTimer = setTimeout(() => void shutdown(), limit);
  }
  function start(id: string, cols: number, rows: number, cwd: string, previous?: Session) {
    const mirror = previous?.mirror ?? new headless.Terminal({cols, rows, scrollback: SCROLLBACK, allowProposedApi: true});
    let serializer = previous?.serializer;
    if (!serializer) {serializer = new serialize.SerializeAddon(); mirror.loadAddon(serializer);}
    const session: Session = previous ?? {id, cwd, cols, rows, createdAt: Date.now(), log: '', base: 0, running: false, exitCode: null, mirror, serializer, watchers: new Set()};
    const pty = spawnPty!(shell, ['-l'], {name: 'xterm-256color', cols, rows, cwd, env: shellEnvironment()});
    Object.assign(session, {pty, running: true, exitCode: null, cols, rows});
    if (previous && (mirror.cols !== cols || mirror.rows !== rows)) mirror.resize(cols, rows);
    pty.onData(data => {
      if (session.pty !== pty) return;
      const offset = end(session);
      session.log += data;
      if (session.log.length > LOG_LIMIT * 1.5) {
        let cut = session.log.length - LOG_LIMIT;
        if (/[\uDC00-\uDFFF]/.test(session.log[cut] ?? '')) cut++;
        session.log = session.log.slice(cut); session.base += cut;
      }
      session.mirror.write(data);
      for (const socket of session.watchers) send(socket, {event: 'output', data, offset, next: end(session)});
    });
    pty.onExit(({exitCode}) => {
      if (session.pty !== pty) return;
      session.running = false; session.exitCode = exitCode ?? null;
      for (const socket of session.watchers) send(socket, {event: 'exit', exitCode: session.exitCode});
    });
    sessions.set(id, session);
    return session;
  }
  function close(session: Session) {
    sessions.delete(session.id);
    const pty = session.pty; session.pty = undefined;
    if (session.running) {try {pty?.kill('SIGHUP');} catch {}}
    session.running = false;
    for (const socket of session.watchers) send(socket, {event: 'closed'});
    session.watchers.clear(); session.mirror.dispose();
  }
  // The mirror is fed every byte as it arrives. Writing '' queues behind them, and
  // its callback runs right after they are parsed, so the snapshot is exactly the
  // screen at `next`.
  function snapshot(session: Session) {
    const next = end(session);
    return new Promise<{data: string; next: number; cols: number; rows: number}>(resolve => session.mirror.write('', () => resolve({
      data: session.serializer.serialize({scrollback: SCROLLBACK}), next, cols: session.mirror.cols, rows: session.mirror.rows,
    })));
  }
  const required = (id: unknown) => {
    const session = typeof id === 'string' ? sessions.get(id) : undefined;
    if (!session) throw new Error('Terminal not found');
    return session;
  };
  const dimension = (value: unknown, max: number) => {
    if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > max) throw new Error('Invalid terminal size');
    return value as number;
  };
  async function action(socket: net.Socket, method: string, params: any) {
    if (method === 'hello') return {version: HOST_VERSION, pid: process.pid};
    if (method === 'list') return [...sessions.values()].map(summary);
    if (method === 'open') {
      if (typeof params.id !== 'string' || !/^[0-9a-f-]{36}$/.test(params.id)) throw new Error('Invalid terminal id');
      const cols = dimension(params.cols, 1000), rows = dimension(params.rows, 500);
      const existing = sessions.get(params.id);
      if (existing && (existing.running || !params.restart)) return summary(existing);
      let cwd = typeof params.cwd === 'string' && path.isAbsolute(params.cwd) ? params.cwd : os.homedir();
      if (!(await stat(cwd).catch(() => undefined))?.isDirectory()) cwd = os.homedir();
      if (existing) existing.mirror.write('\r\n');
      return summary(start(params.id, cols, rows, existing?.cwd ?? cwd, existing));
    }
    if (method === 'input') {
      const session = required(params.id);
      if (typeof params.data !== 'string') throw new Error('Invalid input');
      if (session.running) session.pty!.write(params.data);
      return null;
    }
    if (method === 'resize') {
      const session = required(params.id), cols = dimension(params.cols, 1000), rows = dimension(params.rows, 500);
      if (session.cols === cols && session.rows === rows) return null;
      session.cols = cols; session.rows = rows;
      if (session.running) session.pty!.resize(cols, rows);
      session.mirror.resize(cols, rows);
      return null;
    }
    if (method === 'kill') {const session = sessions.get(params.id); if (session) close(session); idle(); return null;}
    if (method === 'watch') {
      const session = required(params.id);
      for (const other of sessions.values()) other.watchers.delete(socket);
      const offset = Number.isSafeInteger(params.offset) ? params.offset as number : 0;
      if (offset === 0 || offset < session.base || offset > end(session) || end(session) - offset > REPLAY_LIMIT) {
        send(socket, {event: 'snapshot', ...await snapshot(session)});
      } else if (offset < end(session)) send(socket, {event: 'output', data: session.log.slice(offset - session.base), offset, next: end(session)});
      if (!session.running) send(socket, {event: 'exit', exitCode: session.exitCode});
      session.watchers.add(socket);
      return null;
    }
    if (method === 'shutdown') {setTimeout(() => void shutdown(), 10); return null;}
    throw new Error('Unknown terminal host request');
  }
  const server = net.createServer(socket => {
    socket.setEncoding('utf8');
    connections.add(socket); clearTimeout(idleTimer);
    let buffer = '', queue = Promise.resolve();
    socket.on('error', () => {});
    socket.on('close', () => {connections.delete(socket); for (const session of sessions.values()) session.watchers.delete(socket); idle();});
    socket.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 4 * 1024 * 1024) {socket.destroy(); return;}
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        queue = queue.then(async () => {
          let message: any;
          try {
            message = JSON.parse(line);
            send(socket, {id: message.id, result: await action(socket, String(message.method), message.params ?? {})});
          } catch (error) {send(socket, {id: message?.id, error: error instanceof Error ? error.message : String(error)});}
        });
      }
    });
  });
  let stopping: Promise<void> | undefined;
  function shutdown() {
    stopping ??= (async () => {
      for (const session of [...sessions.values()]) close(session);
      await new Promise<void>(resolve => {server.close(() => resolve()); for (const socket of connections) socket.destroy();});
      await unlink(address).catch(() => {});
      options.onShutdown?.();
    })();
    return stopping;
  }
  await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(address, () => resolve());});
  await chmod(address, 0o600);
  idle();
  return {server, shutdown, sessions: () => [...sessions.values()].map(summary)};
}
