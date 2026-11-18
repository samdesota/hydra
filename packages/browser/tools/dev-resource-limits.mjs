import {stat} from 'node:fs/promises';
import path from 'node:path';

// Keep in sync with hydra/dev_resources.cc in the native overlay.
export const maxDevResourceBytes = 16 * 1024 * 1024;
export async function validateDevResources(directory) {
  for (const name of ['api.js', 'layout.js', 'shell.js', 'shell.css', 'agent.js', 'agent.css']) {
    const file = path.join(directory, name);
    const info = await stat(file);
    if (!info.isFile() || info.size > maxDevResourceBytes) {
      throw new Error(`Cannot launch Hydra: ${file} is ${info.size} bytes; the development loader allows at most ${maxDevResourceBytes} bytes per file. Reduce the bundle or raise the loader limit and rebuild the shared native browser.`);
    }
  }
}
