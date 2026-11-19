import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';

// An app kit is one "way of building" Hydra apps: a frontend framework, a
// starter, UI components, a CSS pipeline and the guide agents follow. Every kit
// shares the host runtime (bootstrap, gateway client, server definition), so
// kits differ only in what the frontend imports and how it compiles.
// Descriptors live in kits/<id>/kit.json; paths are relative to the kit directory.
// New apps use DEFAULT_KIT; apps whose app.json has no `kit` predate kits and
// were written for LEGACY_KIT.
export const DEFAULT_KIT = 'react-shadcn';
export const LEGACY_KIT = 'solid-paper';

// Framework compilation and the packages Hydra supplies for it. A second copy of
// any of these would split component state, so apps always use the host's.
export const frameworks = {
  solid: {jsx: 'solid', tsJsx: 'preserve', jsxImportSource: 'solid-js', hostPackages: ['solid-js', '@solidjs/router']},
  react: {jsx: 'automatic', tsJsx: 'react-jsx', jsxImportSource: 'react', hostPackages: ['react', 'react-dom', 'react-router', '@types/react', '@types/react-dom']},
};
// Shared by every kit: the server runtime and the gateway client.
export const commonHostPackages = ['zod', '@438d/hydb', '@438d/hyapp', '@types/node'];
const commonImports = {'@hydra/app-kit': 'src/client.ts', '@hydra/app-kit/server': 'server/definition.ts'};

const relative = z.string().min(1).refine(value => !path.isAbsolute(value) && !value.split(/[\\/]/).includes('..'), 'Kit paths stay inside the kit directory');
const descriptor = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  title: z.string().min(1).max(80),
  description: z.string().min(1).max(400),
  framework: z.enum(Object.keys(frameworks)),
  starter: relative,
  guide: relative,
  // Kit-specific module specifiers, e.g. "@hydra/app-kit/ui" → "ui/index.ts".
  imports: z.record(z.string().regex(/^@hydra\/app-kit\/[a-z][a-z0-9-/]*(?:\.css)?$/), relative).default({}),
  // npm packages the host supplies to apps of this kit (besides the framework's).
  hostPackages: z.array(z.string().min(1)).default([]),
  // Host packages apps may also declare in package.json (for example because a
  // component CLI added them): validation warns and uses the host copy.
  declarable: z.array(z.string().min(1)).default([]),
  // A folder of optional components (components/…, hooks/…) apps_add_components copies.
  registry: relative.optional(),
  css: z.enum(['panda', 'tailwind']),
  // App-relative import prefixes, e.g. {"@/": "."} so `@/lib/utils` is `./lib/utils`.
  appPaths: z.record(z.string().regex(/^[@~#][a-z0-9-]*\/$/), z.string().regex(/^\.(\/[a-z0-9_-]+)*$/)).default({}),
  // Kit-specific agent instructions, appended to the apps toolset's.
  instructions: z.string().min(1).max(4000),
}).strict();

async function readDescriptor(kitDirectory, id) {
  const value = descriptor.parse(JSON.parse(await readFile(path.join(kitDirectory, 'kits', id, 'kit.json'), 'utf8')));
  if (value.id !== id) throw new Error(`Kit ${id} declares id ${value.id}`);
  const framework = frameworks[value.framework];
  const resolve = file => path.join(kitDirectory, file);
  return {
    ...value, kitDirectory, compiler: framework,
    starterDirectory: resolve(value.starter), guidePath: resolve(value.guide), registryDirectory: value.registry && resolve(value.registry),
    imports: Object.fromEntries(Object.entries({...commonImports, ...value.imports}).map(([name, file]) => [name, resolve(file)])),
    hostPackages: [...new Set([...framework.hostPackages, ...commonHostPackages, ...value.hostPackages])],
  };
}

/** Every kit this Hydra runtime provides, default first. */
export async function listKits(kitDirectory) {
  const names = (await readdir(path.join(kitDirectory, 'kits'), {withFileTypes: true})).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const kits = await Promise.all(names.map(name => readDescriptor(kitDirectory, name)));
  return kits.sort((a, b) => Number(b.id === DEFAULT_KIT) - Number(a.id === DEFAULT_KIT));
}

export async function loadKit(kitDirectory, id = DEFAULT_KIT) {
  try {return await readDescriptor(kitDirectory, id);}
  catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    const known = await listKits(kitDirectory).then(kits => kits.map(kit => kit.id).join(', '), () => DEFAULT_KIT);
    throw new Error(`Unknown app kit "${id}". This Hydra provides: ${known}.`);
  }
}

/** The kit an app's app.json selects (apps without `kit` predate kits: solid-paper). */
export async function kitForApp(kitDirectory, directory) {
  const manifest = JSON.parse(await readFile(path.join(directory, 'app.json'), 'utf8'));
  return loadKit(kitDirectory, typeof manifest.kit === 'string' ? manifest.kit : LEGACY_KIT);
}

// esbuild plugin: `@hydra/app-kit/*` resolves to this kit's modules only, and the
// kit's app-relative prefixes (`@/…`) resolve inside the app directory.
export function kitImportsPlugin(kit, directory) {
  const prefixes = Object.entries(kit.appPaths);
  return {name: 'hydra-app-kit-imports', setup(builder) {
    builder.onResolve({filter: /^@hydra\/app-kit(?:\/.*)?$/}, args => {
      const target = kit.imports[args.path];
      if (target) return {path: target};
      return {errors: [{text: `${args.path} is not part of the "${kit.id}" app kit. Available: ${Object.keys(kit.imports).sort().join(', ')}.`}]};
    });
    if (!directory || !prefixes.length) return;
    builder.onResolve({filter: new RegExp('^(?:' + prefixes.map(([prefix]) => prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')')}, async args => {
      const [prefix, base] = prefixes.find(([candidate]) => args.path.startsWith(candidate));
      const result = await builder.resolve('./' + path.posix.join(base, args.path.slice(prefix.length)), {kind: args.kind, resolveDir: directory, importer: args.importer});
      return result.errors.length ? {errors: result.errors} : {path: result.path, external: result.external, sideEffects: result.sideEffects};
    });
  }};
}

/** TypeScript compiler options for an app of this kit. */
export function typecheckOptions(kit) {
  return {
    jsx: kit.compiler.tsJsx, jsxImportSource: kit.compiler.jsxImportSource,
    paths: {
      ...Object.fromEntries(Object.entries(kit.imports).map(([name, file]) => [name, [file]])),
      ...Object.fromEntries(Object.entries(kit.appPaths).map(([prefix, base]) => [prefix + '*', [base + '/*']])),
    },
  };
}
