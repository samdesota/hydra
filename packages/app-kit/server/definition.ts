import type {ReadPolicy} from '@438d/hydb';
import type {Migration, NodeStorageOptions} from '@438d/hydb/node';
import type {GatewayReadRegistry, ServerCommandRegistry} from '@438d/hyapp';
import {appPrincipal, type AppPrincipal, type AppAsset} from '../src/protocol.ts';
export {appPrincipal};
export type {AppPrincipal};

export type AssetAction = 'list' | 'read' | 'upload' | 'delete';
export interface AppDefinition<Commands extends ServerCommandRegistry = ServerCommandRegistry> {
  principal: typeof appPrincipal;
  schema: NodeStorageOptions['schema'];
  migrations: readonly Migration[];
  commands: Commands;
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
