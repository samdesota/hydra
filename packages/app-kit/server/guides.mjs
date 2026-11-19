import {readFile, readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {DEFAULT_KIT, listKits} from '../tools/kits.mjs';

// The guide for one app kit (its framework, UI library and styling).
export async function readKitGuide(kit) {
  return {title: `App kit ${kit.id}: ${kit.title}`, source: `AppKit/${path.relative(kit.kitDirectory, kit.guidePath).split(path.sep).join('/')}`,
    content: `Kit instructions: ${kit.instructions}\n\n` + await readFile(kit.guidePath, 'utf8')};
}

// The kit catalog appended to the core guide, so agents can choose a kit.
function catalog(kits) {
  return '\n\n## Available kits\n\n' + kits.map(kit => `- \`${kit.id}\`${kit.id === DEFAULT_KIT ? ' (default)' : ''}: ${kit.title}. ${kit.description}`).join('\n') + '\n';
}

// Resolve from the actual kit runtime, not the checkout or a separately pinned
// documentation package. Never cache contents: a new turn sees installed updates.
// `kits` lists the app kits whose own guides to include (those in use), or 'all'.
export async function readAppGuides(kitDirectory, {kits: selected = []} = {}) {
  const kits = await listKits(kitDirectory);
  const wanted = selected === 'all' ? kits : kits.filter(kit => selected.includes(kit.id));
  const resolve = createRequire(path.join(kitDirectory, 'package.json'));
  let folder = path.dirname(resolve.resolve('@438d/hydb'));
  let pkg;
  while (true) {
    pkg = await readFile(path.join(folder, 'package.json'), 'utf8').then(JSON.parse).catch(error => {if (error.code === 'ENOENT') return undefined; throw error;});
    if (pkg?.name === '@438d/hydb') break;
    const parent = path.dirname(folder);
    if (parent === folder) throw new Error('Cannot locate the installed HyDB package guide');
    folder = parent;
  }
  const root = path.join(folder, 'skills/hydb');
  const main = await readFile(path.join(root, 'SKILL.md'), 'utf8');
  const references = [];
  async function walk(directory, prefix = '') {
    for (const entry of (await readdir(directory, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix + entry.name;
      if (entry.isDirectory()) await walk(path.join(directory, entry.name), relative + '/');
      else if (entry.isFile() && entry.name.endsWith('.md') && relative !== 'SKILL.md') references.push({path: relative, content: await readFile(path.join(directory, entry.name), 'utf8')});
    }
  }
  await walk(root);
  return [
    {title: 'AppKit core: app kits, gateway and development tools', source: 'AppKit/guides/core.md', content: await readFile(path.join(kitDirectory, 'guides/core.md'), 'utf8') + catalog(kits)},
    {title: `HyDB ${pkg.version}: installed package guide`, source: `@438d/hydb@${pkg.version}/skills/hydb`,
      content: `Package: @438d/hydb\nVersion: ${pkg.version}\nThe following files are supplied verbatim by this installed package. Relative reference links refer to the included files below.\n\n## SKILL.md\n\n${main}` + references.map(file => `\n\n## ${file.path}\n\n${file.content}`).join('')},
    ...await Promise.all(wanted.map(readKitGuide)),
  ];
}
