import {hyapp, type CommandRegistry, type GatewayReadRegistry, type GatewayClientTransport} from '@438d/hyapp';
import {assetMetadata, type AppAsset, type AppManifest} from './protocol.ts';
export type {AppAsset, AppManifest};
export type AppConnection = {manifest: AppManifest; installationId: string; call(operation: string, input?: unknown): Promise<unknown>; subscribe(name: string, receive: (value: unknown) => void, onError?: (error: unknown) => void): () => void};
declare global {interface Window {hydraAppConnection?: AppConnection}}

// Apps receive a private, bound capability, never a URL or HTTP token.
export async function connectApp<const Registry extends CommandRegistry>(options: {
  commands: Registry; reads: GatewayReadRegistry; connection?: AppConnection;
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
  return {client, manifest: connection.manifest, installationId: connection.installationId, assets: {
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
