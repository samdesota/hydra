// Fill a task app's sidebar with sample tabs, once per task profile, so drag and layout work has material.
import {readFile, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';

const groups = [
  ['Inbox', []],
  ['Design review', ['Figma mocks', 'Feedback notes', 'Spec draft']],
  ['Release checklist', []],
  ['Research', ['Paper: drag affordances', 'Forum thread', 'Benchmarks']],
  ['Calendar', []],
  ['Docs home', ['API reference']],
  ['Team chat', []],
  ['Analytics', []],
];
const folderTabs = ['Archived plan', 'Old notes'];

// Resolves once Chromium writes a DevToolsActivePort newer than `since`.
async function portFile(profile, since, alive) {
  const file = path.join(profile, 'DevToolsActivePort');
  // `until` retries thrown errors, so report an exited app as a value to stop waiting immediately.
  const result = await until('task app debugging port', async () => {
    if (!alive()) return {exited: true};
    const info = await stat(file).catch(() => null);
    return info && info.mtimeMs > since ? {text: await readFile(file, 'utf8')} : null;
  }, 60 * 60_000);
  if (result.exited) throw new Error('task app exited');
  return result.text;
}

export async function portTime(profile) {
  return (await stat(path.join(profile, 'DevToolsActivePort')).catch(() => null))?.mtimeMs ?? 0;
}

export async function seedTaskApp(profile, since, alive) {
  const marker = path.join(profile, 'hydra-sample-tabs');
  if (await stat(marker).catch(() => null)) return;
  const [port, endpoint] = (await portFile(profile, since, alive)).trim().split('\n');
  const cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, {write: () => {}});
  try {
    const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')), 60_000);
    const shell = await cdp.attach(target.targetId);
    const evaluate = code => cdp.evaluate(shell, code);
    await until('shell ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true'"), 60_000);
    await evaluate(`(async () => {
      // Pages carry their own title so loading them keeps the sidebar label.
      const make = (title, parent) => hydra.workspaces.createTab('data:text/html,' + encodeURIComponent('<title>' + title + '</title><h1>' + title + '</h1>'), title, parent);
      for (const [title, children] of ${JSON.stringify(groups)}) {
        const parent = await make(title);
        for (const child of children) await make(child, parent.id);
      }
      const archived = [];
      for (const title of ${JSON.stringify(folderTabs)}) archived.push((await make(title)).id);
      await hydra.workspaces.createFolder(archived);
    })()`);
    await writeFile(marker, new Date().toISOString() + '\n');
    console.log('Added sample tabs to the task app sidebar.');
  } finally {
    cdp.socket.close();
  }
}
