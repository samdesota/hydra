import {hyapp, type CommandRegistry, type GatewayReadRegistry, type GatewayClientTransport} from '@438d/hyapp';
import {assetMetadata, type AppAsset, type AppManifest} from './protocol.ts';
import type {FunctionChunk, FunctionContracts, FunctionInput, FunctionResult, FunctionStream, StreamingFunctionName} from './functions.ts';
export type {AppAsset, AppManifest};
export {defineFunctions, type FunctionContract, type FunctionContracts, type FunctionInput, type FunctionResult, type FunctionChunk, type FunctionStream, type StreamingFunctionName} from './functions.ts';
// The host stores the app's current route in its tab or card URL. `initial` is
// the saved route; `report` publishes changes; `follow` receives in-app link
// clicks and host-initiated navigations. Use HydraRouter rather than this directly.
export type AppRouteChannel = {initial: string; report(path: string): void; follow(listener: (path: string) => void): () => void};
// One delivery from a running streaming function: chunks produced since the
// previous batch. The last batch has `done` with the `result` or an `error`.
export type StreamBatch = {chunks: unknown[]; done: boolean; result?: unknown; error?: string};
export type AppConnection = {manifest: AppManifest; installationId: string; route?: AppRouteChannel; call(operation: string, input?: unknown): Promise<unknown>; subscribe(name: string, receive: (value: unknown) => void, onError?: (error: unknown) => void): () => void;
  stream?(name: string, input: unknown, receive: (batch: StreamBatch) => void, onError?: (error: unknown) => void): () => void};
declare global {interface Window {hydraAppConnection?: AppConnection}}

// Apps receive a private, bound capability, never a URL or HTTP token.
export async function connectApp<const Registry extends CommandRegistry, const Functions extends FunctionContracts = {}>(options: {
  commands: Registry; reads: GatewayReadRegistry; functions?: Functions; connection?: AppConnection;
}) {
  const connection = options.connection ?? window.hydraAppConnection;
  if (!connection) throw new Error('Open this app in a Hydra app tab or app card.');
  const names = new Map(Object.entries(options.reads).map(([name, query]) => [query, name]));
  const nameOf = (query: Parameters<GatewayClientTransport['fetch']>[0]) => {
    const name = names.get(query); if (!name) throw new Error('Unregistered app read'); return name;
  };
  const transport: GatewayClientTransport = {
    fetch(query) {return connection.call('fetch', {name: nameOf(query)});},
    subscribe(query, receive, onError) {return connection.subscribe(nameOf(query), receive, onError);},
    async dispatch(request) {return await connection.call('dispatch', request) as {result: unknown};},
  };
  const client = hyapp.gatewayClient({registry: options.commands, transport});
  // Calls a server function from model.ts `functions`. Use it for third-party
  // APIs, secrets and other work that belongs in the backend.
  async function call<const Name extends Extract<keyof Functions, string>>(name: Name, input: FunctionInput<Functions[Name]>): Promise<FunctionResult<Functions[Name]>> {
    return await connection!.call('call', {name, input}) as FunctionResult<Functions[Name]>;
  }
  // Starts a streaming server function (a contract with `chunk`). Iterate the
  // result with `for await`; breaking out or calling cancel() stops the handler.
  function stream<const Name extends StreamingFunctionName<Functions>>(name: Name, input: FunctionInput<Functions[Name]>): FunctionStream<FunctionChunk<Functions[Name]>, FunctionResult<Functions[Name]>> {
    if (!connection!.stream) throw new Error('This Hydra host does not support streaming functions');
    return createStream((receive, onError) => connection!.stream!(name, input, receive, onError)) as FunctionStream<FunctionChunk<Functions[Name]>, FunctionResult<Functions[Name]>>;
  }
  return {client, call, stream, manifest: connection.manifest, installationId: connection.installationId, assets: {
    async list(): Promise<AppAsset[]> {return assetMetadata.array().parse(await connection.call('assets.list'));},
    async upload(file: Blob, name: string): Promise<AppAsset> {
      const bytes = new Uint8Array(await file.arrayBuffer()); let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      return assetMetadata.parse(await connection.call('assets.upload', {data: btoa(binary), name, mimeType: file.type || 'application/octet-stream'}));
    },
    async read(id: string): Promise<Blob> {
      const value = await connection.call('assets.read', {id}) as {mimeType: string; data: string};
      return new Blob([Uint8Array.from(atob(value.data), character => character.charCodeAt(0))], {type: value.mimeType});
    },
    async remove(id: string): Promise<void> {await connection.call('assets.remove', {id});},
  }};
}

// Adapts batch delivery to an async iterator plus a result promise.
export function createStream(start: (receive: (batch: StreamBatch) => void, onError: (error: unknown) => void) => () => void): FunctionStream<unknown> {
  const queue: unknown[] = [];
  let waiter: {resolve: (step: IteratorResult<unknown>) => void; reject: (error: unknown) => void} | undefined;
  let finished = false, cancelled = false, failure: unknown, settle!: {resolve: (value: unknown) => void; reject: (error: unknown) => void};
  const result = new Promise<unknown>((resolve, reject) => {settle = {resolve, reject};});
  result.catch(() => {}); // Callers that only iterate need not observe the result.
  const finish = (error?: unknown, value?: unknown) => {
    if (finished) return; finished = true; failure = error;
    if (error === undefined) settle.resolve(value); else settle.reject(error);
    const pending = waiter; waiter = undefined;
    if (pending && !queue.length) error === undefined || cancelled ? pending.resolve({value: undefined, done: true}) : pending.reject(error);
  };
  const stop = start(batch => {
    if (finished) return;
    for (const chunk of batch.chunks) {
      if (waiter) {const pending = waiter; waiter = undefined; pending.resolve({value: chunk, done: false});}
      else queue.push(chunk);
    }
    if (batch.done) finish(batch.error === undefined ? undefined : new Error(batch.error), batch.result);
  }, error => finish(error ?? new Error('Stream failed')));
  // Cancelling ends iteration normally; `result` rejects with "Stream cancelled".
  const cancel = () => {if (finished) return; cancelled = true; stop(); finish(new Error('Stream cancelled'));};
  return {
    result, cancel,
    [Symbol.asyncIterator]() {return {
      next() {
        if (queue.length) return Promise.resolve({value: queue.shift(), done: false});
        if (finished) return failure === undefined || cancelled ? Promise.resolve({value: undefined, done: true}) : Promise.reject(failure);
        return new Promise((resolve, reject) => {waiter = {resolve, reject};});
      },
      return() {cancel(); queue.length = 0; return Promise.resolve({value: undefined, done: true});},
    };},
  };
}
