import {hyapp} from '@438d/hyapp';
import {httpGatewayTransport} from '@438d/hyapp/http';
import {clientCommands, reads} from './model';
export async function connect() {
  const response = await fetch('/api/config');
  if (!response.ok) throw new Error('Cannot connect to Factory.');
  const config: {token: string; repository: string} = await response.json();
  const client = hyapp.gatewayClient({registry: clientCommands, transport: httpGatewayTransport({
    reads, headers: () => ({'x-factory-token': config.token}),
  })});
  return {client, token: config.token, repository: config.repository};
}
export type Connection = Awaited<ReturnType<typeof connect>>;
