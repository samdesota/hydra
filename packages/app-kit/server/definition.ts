import type {ReadPolicy} from '@438d/hydb';
import type {Migration, NodeStorageOptions} from '@438d/hydb/node';
import type {GatewayReadRegistry, GatewaySession, ServerCommandRegistry} from '@438d/hyapp';
import type {z} from 'zod';
import {appPrincipal, type AppPrincipal, type AppAsset} from '../src/protocol.ts';
import type {FunctionContracts, FunctionResult} from '../src/functions.ts';
export {appPrincipal};
export type {AppPrincipal};
export {defineFunctions} from '../src/functions.ts';

// Server functions run outside any database transaction. Use `gateway` for
// policy-checked reads and commands, and `assets` for this installation's files.
export interface FunctionContext<Commands extends ServerCommandRegistry = ServerCommandRegistry> {
  principal: AppPrincipal;
  gateway: GatewaySession<Commands>;
  assets: {
    list(): Promise<AppAsset[]>;
    upload(bytes: Uint8Array, name: string, mimeType: string): Promise<AppAsset>;
    read(id: string): Promise<{asset: AppAsset; bytes: Uint8Array}>;
    remove(id: string): Promise<void>;
  };
}
export type FunctionHandlers<Contracts extends FunctionContracts, Commands extends ServerCommandRegistry = ServerCommandRegistry> = {
  [Name in keyof Contracts]: (context: FunctionContext<Commands>, input: z.output<Contracts[Name]['input']>) => FunctionResult<Contracts[Name]> | Promise<FunctionResult<Contracts[Name]>>;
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
}
export function defineApp<const Commands extends ServerCommandRegistry>(definition: Omit<AppDefinition<Commands>, 'principal'>) {return {...definition, principal: appPrincipal};}
