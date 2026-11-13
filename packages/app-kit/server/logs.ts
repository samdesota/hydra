import {AsyncLocalStorage} from 'node:async_hooks';
import {format} from 'node:util';

export type LogTarget = 'frontend' | 'backend';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogEntry = {sequence: number; time: number; target: LogTarget; level: LogLevel; message: string};
export type LogQuery = {target?: LogTarget | 'all'; since?: number; limit?: number; level?: LogLevel};

// Per-installation ring buffers. App server modules run inside this worker, so
// console output is attributed through the async context of the app request
// that produced it; output outside any app request stays on stderr only.
const MAX_ENTRIES = 1000, MAX_MESSAGE = 4000;
const levels: Record<string, LogLevel> = {debug: 'debug', trace: 'debug', log: 'info', info: 'info', warn: 'warn', error: 'error'};
const rank: Record<LogLevel, number> = {debug: 0, info: 1, warn: 2, error: 3};
const context = new AsyncLocalStorage<(level: LogLevel, message: string) => void>();
let installed = false, writing = 0;
function installConsole() {
  if (installed) return; installed = true;
  for (const [method, level] of Object.entries(levels)) {
    const original = (console as any)[method] as (...args: unknown[]) => void;
    (console as any)[method] = function (...args: unknown[]) {
      const sink = context.getStore();
      // Console methods may delegate to each other (the worker maps log to error).
      if (sink && !writing) {try {sink(level, format(...args));} catch {}}
      writing++;
      try {return original.apply(console, args);} finally {writing--;}
    };
  }
}

export function createAppLogs() {
  const buffers = new Map<string, LogEntry[]>();
  let sequence = 0;
  function add(id: string, target: LogTarget, level: LogLevel, message: string, time = Date.now()) {
    let entries = buffers.get(id);
    if (!entries) {entries = []; buffers.set(id, entries);}
    entries.push({sequence: ++sequence, time, target, level, message: message.length > MAX_MESSAGE ? message.slice(0, MAX_MESSAGE) + '…' : message});
    if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  }
  return {
    add,
    /** Run app backend code so its console output is recorded for `id`. */
    capture<T>(id: string, action: () => T): T {
      installConsole();
      return context.run((level, message) => add(id, 'backend', level, message), action);
    },
    read(id: string, query: LogQuery = {}) {
      const target = query.target ?? 'all', since = query.since ?? 0, limit = Math.min(Math.max(query.limit ?? 200, 1), MAX_ENTRIES);
      const all = buffers.get(id) ?? [];
      const matches = all.filter(entry => entry.sequence > since && (target === 'all' || entry.target === target) && (!query.level || rank[entry.level] >= rank[query.level]));
      const entries = matches.slice(-limit);
      return {entries, next: all.at(-1)?.sequence ?? since, truncated: matches.length > entries.length};
    },
    clear(id: string) {buffers.delete(id);},
  };
}
export type AppLogs = ReturnType<typeof createAppLogs>;
