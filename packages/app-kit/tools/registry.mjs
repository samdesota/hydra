import {access, copyFile, mkdir, readFile, readdir} from 'node:fs/promises';
import path from 'node:path';

// A kit's component registry: optional source files (components/ui/<name>.tsx,
// hooks/<name>.ts) that apps copy in and then own, like `shadcn add` but offline
// and matched to the packages Hydra supplies. Files import each other with the
// kit's app prefix (`@/components/ui/button`); those imports come along.
const exists = file => access(file).then(() => true, () => false);
const local = /from\s+['"]@\/((?:components\/ui|hooks)\/[a-z0-9-]+)['"]/g;

export async function listComponents(kit) {
  if (!kit.registryDirectory) return [];
  return (await readdir(path.join(kit.registryDirectory, 'components/ui'))).filter(name => name.endsWith('.tsx')).map(name => name.slice(0, -4)).sort();
}

async function locate(kit, specifier) {
  for (const extension of ['.tsx', '.ts']) {
    const file = path.join(kit.registryDirectory, specifier + extension);
    if (await exists(file)) return {relative: specifier + extension, file};
  }
  throw new Error(`The ${kit.id} registry is missing ${specifier}`);
}

/**
 * Copies components and the registry files they import into an app. Existing
 * files are kept (the app may have edited them); `overwrite` replaces only the
 * requested components, never their dependencies.
 */
export async function addComponents(kit, directory, names, {overwrite = false} = {}) {
  if (!kit.registryDirectory) throw new Error(`The ${kit.id} kit has no component registry.`);
  const available = await listComponents(kit);
  const unknown = names.filter(name => !available.includes(name));
  if (unknown.length) throw new Error(`Unknown ${kit.id} component${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. Available: ${available.join(', ')}.`);
  const files = new Map(), queue = names.map(name => 'components/ui/' + name), requested = new Set(queue);
  while (queue.length) {
    const specifier = queue.shift();
    if (files.has(specifier)) continue;
    const found = await locate(kit, specifier); files.set(specifier, found);
    for (const [, dependency] of (await readFile(found.file, 'utf8')).matchAll(local)) if (!files.has(dependency)) queue.push(dependency);
  }
  const added = [], kept = [];
  for (const [specifier, {relative, file}] of files) {
    const target = path.join(directory, relative);
    if (await exists(target) && !(overwrite && requested.has(specifier))) {kept.push(relative); continue;}
    await mkdir(path.dirname(target), {recursive: true}); await copyFile(file, target);
    added.push({path: relative, ...(requested.has(specifier) ? {} : {dependency: true})});
  }
  return {added, kept};
}
