#!/usr/bin/env node
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildApp} from './build.mjs';
import {DEFAULT_KIT, listKits, loadKit} from './kits.mjs';
import {identifier} from '../src/protocol.ts';
const kitDirectory = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2), flag = args.indexOf('--kit');
const kitId = flag === -1 ? DEFAULT_KIT : args.splice(flag, 2)[1];
const [command, location] = args;
if (command === 'kits' && args.length === 1) {
  for (const kit of await listKits(kitDirectory)) console.log(`${kit.id}${kit.id === DEFAULT_KIT ? ' (default)' : ''}: ${kit.title}. ${kit.description}`);
} else if (!kitId || !['create', 'build'].includes(command) || args.length !== 2 || (command === 'build' && flag !== -1)) usage();
else {
  const directory = path.resolve(location);
  if (command === 'create') {
    const id = identifier.parse(path.basename(directory));
    const kit = await loadKit(kitDirectory, kitId);
    await mkdir(path.dirname(directory), {recursive: true}); await mkdir(directory);
    await cp(kit.starterDirectory, directory, {recursive: true, filter: source => !['.hydra', 'node_modules'].includes(path.basename(source))});
    const manifest = JSON.parse(await readFile(path.join(directory, 'app.json'), 'utf8'));
    await writeFile(path.join(directory, 'app.json'), JSON.stringify({...manifest, id, name: id, kit: kit.id}, null, 2) + '\n');
    console.log(`Created ${directory} with the ${kit.id} kit. Run hydra-app build ${location}`);
  } else {
    const {manifest, output} = await buildApp(directory);
    console.log(`Built ${manifest.name}: ${output}\nIn Hydra, right-click a whiteboard → New app → Install app and enter this bundle directory.`);
  }
}
function usage() {
  console.error('Usage: hydra-app create [--kit <kit>] <app-directory> | hydra-app build <app-directory> | hydra-app kits\nInstall the built .hydra directory from a whiteboard’s New app menu.');
  process.exitCode = 1;
}
