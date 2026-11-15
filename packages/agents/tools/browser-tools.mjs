import {writeFile} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {wrappedBrowserTools} from '../server/browser-control.mjs';

// The browser toolset's Playwright MCP tool definitions, stored so the worker
// starts without loading Playwright. Regenerate after upgrading @playwright/mcp:
//   node packages/agents/tools/browser-tools.mjs
// tests/browser-control.test.mjs fails while the stored copy is stale.
export const catalogFile = fileURLToPath(new URL('../server/browser-tools.json', import.meta.url));

export async function readBrowserToolCatalog() {
  const [{createConnection}, {Client}, {InMemoryTransport}] = await Promise.all([
    import('@playwright/mcp'), import('@modelcontextprotocol/sdk/client/index.js'), import('@modelcontextprotocol/sdk/inMemory.js')]);
  const server = await createConnection({capabilities: ['core', 'core-tabs']});
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  const client = new Client({name: 'hydra-catalog', version: '1.0.0'});
  await client.connect(local);
  try {
    const tools = new Map((await client.listTools()).tools.map(tool => [tool.name, tool]));
    return wrappedBrowserTools.filter(name => tools.has(name)).map(name => {
      const {description, inputSchema, annotations} = tools.get(name);
      return {name, description, inputSchema, ...(annotations ? {annotations} : {})};
    });
  } finally {await client.close();}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await writeFile(catalogFile, JSON.stringify(await readBrowserToolCatalog(), null, 2) + '\n');
  console.log('Wrote', catalogFile);
}
