import type {ReadPolicy} from '@438d/hydb';
import type {Migration, NodeStorageOptions} from '@438d/hydb/node';
import type {GatewayReadRegistry, GatewaySession, ServerCommandRegistry} from '@438d/hyapp';
import type {z} from 'zod';
import {appPrincipal, type AppPrincipal, type AppAsset} from '../src/protocol.ts';
import type {FunctionContract, FunctionContracts, FunctionResult} from '../src/functions.ts';
export {appPrincipal};
export type {AppPrincipal};
export {defineFunctions} from '../src/functions.ts';

// Hydra's AI models, exposed as an OpenAI Chat Completions endpoint. Pass
// `fetch` to the `openai` package (or any OpenAI-compatible client) with any
// base URL ending in /v1. Credentials stay in Hydra; `model: "default"` is the
// user's chosen Apps model. Requests to https://openrouter.ai/api/… also go
// through it with the user's OpenRouter key, so `@openrouter/sdk` works with
// `httpClient: new HTTPClient({fetcher: ai.fetch})`; account endpoints are refused.
export interface AppAI {fetch: typeof fetch}
// Server functions run outside any database transaction. Use `gateway` for
// policy-checked reads and commands, and `assets` for this installation's files.
// `signal` aborts when the caller cancels, the view closes or the app stops.
export interface FunctionContext<Commands extends ServerCommandRegistry = ServerCommandRegistry> {
  principal: AppPrincipal;
  gateway: GatewaySession<Commands>;
  signal: AbortSignal;
  ai: AppAI;
  assets: {
    list(): Promise<AppAsset[]>;
    upload(bytes: Uint8Array, name: string, mimeType: string): Promise<AppAsset>;
    read(id: string): Promise<{asset: AppAsset; bytes: Uint8Array}>;
    remove(id: string): Promise<void>;
  };
}
// Streaming contracts (with `chunk`) take an async generator: yield chunks and
// optionally return the declared output.
export type FunctionHandler<Contract extends FunctionContract, Commands extends ServerCommandRegistry = ServerCommandRegistry> =
  Contract extends {chunk: infer Chunk extends z.ZodType}
    ? (context: FunctionContext<Commands>, input: z.output<Contract['input']>) => AsyncGenerator<z.input<Chunk>, FunctionResult<Contract> | void, undefined>
    : (context: FunctionContext<Commands>, input: z.output<Contract['input']>) => FunctionResult<Contract> | Promise<FunctionResult<Contract>>;
export type FunctionHandlers<Contracts extends FunctionContracts, Commands extends ServerCommandRegistry = ServerCommandRegistry> = {
  [Name in keyof Contracts]: FunctionHandler<Contracts[Name], Commands>;
};
export interface AppFunctions {contracts: FunctionContracts; handlers: Record<string, (context: FunctionContext<any>, input: any) => unknown>}
// Pair model.ts contracts with server-only handlers.
export function implementFunctions<const Contracts extends FunctionContracts, Commands extends ServerCommandRegistry = ServerCommandRegistry>(
  contracts: Contracts, handlers: FunctionHandlers<Contracts, Commands>): AppFunctions {
  return {contracts, handlers: handlers as AppFunctions['handlers']};
}

export type AssetAction = 'list' | 'read' | 'upload' | 'delete';
export interface AppDefinition<Commands extends ServerCommandRegistry = ServerCommandRegistry> {
  principal: typeof appPrincipal;
  schema: NodeStorageOptions['schema'];
  migrations: readonly Migration[];
  commands: Commands;
  functions?: AppFunctions;
  reads: GatewayReadRegistry;
  readPolicies: readonly ReadPolicy<AppPrincipal>[];
  // Required and enforced on the host. Future authenticated hosts can supply a
  // different userId without changing app commands or the frontend transport.
  assets: {
    authorize(principal: AppPrincipal, action: AssetAction, asset?: AppAsset): boolean | Promise<boolean>;
    maxFileBytes?: number;
    maxTotalBytes?: number;
  };
  // Called once before Hydra removes this installation (its code and data are
  // deleted afterwards). Stop anything the app started outside Hydra, such as
  // detached helper processes. Updates and restarts never call it.
  uninstall?(context: {principal: AppPrincipal}): void | Promise<void>;
}
export function defineApp<const Commands extends ServerCommandRegistry>(definition: Omit<AppDefinition<Commands>, 'principal'>) {return {...definition, principal: appPrincipal};}
