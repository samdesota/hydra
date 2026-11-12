#!/usr/bin/env node
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildApp} from './build.mjs';
import {identifier} from '../src/protocol.ts';
const [command, location] = process.argv.slice(2);
if (!location || !['create', 'build'].includes(command) || process.argv.length !== 4) {
  console.error('Usage: hydra-app create|build <app-directory>. Install the built .hydra directory from a whiteboard’s New app menu.');
  process.exitCode = 1;
} else {
  const directory = path.resolve(location);
  if (command === 'create') {
    const id = identifier.parse(path.basename(directory));
    await mkdir(path.dirname(directory), {recursive: true}); await mkdir(directory);
    await cp(fileURLToPath(new URL('../starter', import.meta.url)), directory, {recursive: true, filter: source => path.basename(source) !== '.hydra'});
    const manifest = JSON.parse(await readFile(path.join(directory, 'app.json'), 'utf8'));
    await writeFile(path.join(directory, 'app.json'), JSON.stringify({...manifest, id, name: id}, null, 2) + '\n');
    console.log(`Created ${directory}. Run hydra-app build ${location}`);
  } else {
    const {manifest, output} = await buildApp(directory);
    console.log(`Built ${manifest.name}: ${output}\nIn Hydra, right-click a whiteboard → New app → Install app and enter this bundle directory.`);
  }
}
