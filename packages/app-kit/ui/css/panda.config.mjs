// Panda CSS config for Hydra apps. Every token resolves to the kit's --ds-*
// variable, so `css()` styles follow Hydra's theme and workspace hue live.
// Regenerate the typed helpers after editing: `npm run css:codegen --workspace=@hydra/app-kit`.
import {defineConfig} from '@pandacss/dev';
import {preset as base} from '@pandacss/preset-base';

const vars = (names, prefix) => Object.fromEntries(names.map(name => [name, {value: `var(--ds-${prefix}${name})`}]));
const space = {
  0: {value: '0'},
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 8, 12].map(step => [step, {value: `var(--ds-space-${step})`}])),
  // The paper alignment lines: shapes start on `edge`, text sits `inset` in.
  edge: {value: 'var(--ds-edge)'},
  inset: {value: 'var(--ds-inset)'},
};

export default defineConfig({
  preflight: false,
  strictTokens: true,
  // Apps import everything from one module: `import {css, cx, cva} from '@hydra/app-kit/css'`.
  importMap: {css: '@hydra/app-kit/css', recipes: '@hydra/app-kit/css', patterns: '@hydra/app-kit/css', jsx: '@hydra/app-kit/css'},
  // Kit tokens such as --ds-edge and --ds-wash are set on the app (and change
  // with its width), so Panda's token variables are declared there too.
  cssVarRoot: ':root, :host, .ds-app, .ds-app > *',
  outdir: 'styled-system',
  include: [],
  // Panda's utilities and patterns without its default theme: Hydra's tokens are the only theme.
  presets: [base],
  conditions: {
    // Hydra sets data-theme on the app document.
    light: '[data-theme=light] &',
    dark: '[data-theme=dark] &',
    // App widths (container queries on the app, like the kit's layouts): compact < 480px.
    regular: '@container ds-app (width >= 480px)',
    wide: '@container ds-app (width >= 720px)',
  },
  theme: {
    tokens: {
      spacing: space,
      sizes: {
        ...space,
        full: {value: '100%'}, min: {value: 'min-content'}, max: {value: 'max-content'}, fit: {value: 'fit-content'},
        readable: {value: '680px'}, sidebar: {value: '320px'},
      },
      colors: {
        ...vars(['text', 'text-secondary', 'text-muted', 'accent', 'accent-text', 'accent-soft', 'on-accent',
          'success', 'success-soft', 'warning', 'warning-soft', 'danger', 'danger-soft', 'wash', 'wash-strong', 'app-bg'], ''),
        transparent: {value: 'transparent'},
        current: {value: 'currentColor'},
      },
      radii: {...vars(['sm', 'md', 'lg', 'xl'], 'radius-'), full: {value: '9999px'}},
      // xs 11px, sm 12px, md 13px (body), lg 15px; xl and 2xl for display headings.
      fontSizes: {...vars(['xs', 'sm', 'md', 'lg'], 'text-'), xl: {value: '20px'}, '2xl': {value: '26px'}},
      letterSpacings: {tight: {value: '-.01em'}, normal: {value: '0'}, wide: {value: '.04em'}},
      fonts: {sans: {value: 'var(--ds-font)'}, serif: {value: 'var(--ds-serif)'}, mono: {value: 'var(--ds-mono)'}},
      fontWeights: {normal: {value: '400'}, medium: {value: '500'}, semibold: {value: '600'}},
      lineHeights: {tight: {value: '1.25'}, normal: {value: '1.5'}, relaxed: {value: '1.75'}},
      durations: {fast: {value: 'var(--ds-motion)'}},
    },
  },
});
