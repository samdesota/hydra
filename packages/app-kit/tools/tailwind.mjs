import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {compile} from '@tailwindcss/node';
import {Scanner} from '@tailwindcss/oxide';

// Tailwind CSS v4 for kits whose `css` is "tailwind". An app stylesheet that
// imports "tailwindcss" is compiled when the frontend bundle imports it; the
// classes come from scanning the app's source (never node_modules or build
// output). Kit stylesheets are imported as "@hydra/app-kit/<name>.css".
const ignored = ['.hydra', 'node_modules'];

export async function compileTailwind(file, {directory, kit}) {
  const source = await readFile(file, 'utf8');
  const compiler = await compile(source, {
    base: path.dirname(file), from: file, onDependency() {},
    async customCssResolver(id) {
      const target = kit.imports[id];
      return target?.endsWith('.css') ? target : undefined;
    },
  });
  if (compiler.root === 'none' && !compiler.sources.length) return compiler.build([]);
  const sources = [
    ...(compiler.root === 'none' ? [] : [compiler.root ? {...compiler.root, negated: false} : {base: directory, pattern: '**/*', negated: false}]),
    ...compiler.sources,
    ...ignored.map(name => ({base: directory, pattern: name + '/**', negated: true})),
  ];
  return compiler.build(new Scanner({sources}).scan());
}

// Theme rules a component CLI (`shadcn add`, `shadcn init`) appends to the app
// stylesheet. Hydra sets data-theme, never a .dark class, so these would pin the
// colours they define and break dark mode.
export function themeOverrides(text) {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const problems = [];
  if (/@custom-variant\s+dark\b/.test(css)) problems.push('a @custom-variant dark rule');
  if (/(^|[\s,}])\.dark\s*[{,]/.test(css)) problems.push('a .dark { … } block (and the :root block of literal colours added with it)');
  return problems;
}

/** esbuild plugin: compile app stylesheets that use Tailwind. */
export function tailwindPlugin({directory, kit}) {
  return {name: 'hydra-tailwind', setup(builder) {
    builder.onLoad({filter: /\.css$/}, async ({path: file}) => {
      if (!file.startsWith(directory + path.sep) || file.split(path.sep).includes('node_modules')) return undefined;
      const text = await readFile(file, 'utf8');
      if (!/@import\s+["']tailwindcss["']/.test(text)) return undefined;
      const overrides = themeOverrides(text);
      if (overrides.length) return {errors: [{text: `${path.relative(directory, file)} contains ${overrides.join(' and ')}, probably added by the shadcn CLI. Hydra sets the light/dark theme and @hydra/app-kit/shadcn.css derives every shadcn colour variable from it: delete those rules.`}]};
      try {return {contents: await compileTailwind(file, {directory, kit}), loader: 'css', resolveDir: path.dirname(file)};}
      catch (error) {return {errors: [{text: `Tailwind CSS failed in ${path.relative(directory, file)}: ${error.message}`}]};}
    });
  }};
}
