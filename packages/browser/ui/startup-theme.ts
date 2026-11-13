import tokens from '../../app-kit/ui/foundation/tokens.css';
import {readThemeMode} from './design-system/theme';
import {normalizeHue, readLegacyHue} from './workspace-appearance';

const HUE_CACHE = 'hydra.startup.hue';

// The same tokens paint the loading document and the eventual shell. Keep a
// per-window hue for reloads and a last-used fallback for a fresh browser launch.
export function syncStartupTheme(theme: 'light' | 'dark', hue: number) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  root.style.setProperty('--ds-hue', String(hue));
  try { sessionStorage.setItem(HUE_CACHE, String(hue)); } catch {}
  try { localStorage.setItem(HUE_CACHE, String(hue)); } catch {}
}

export function prepareStartupTheme() {
  let hue = readLegacyHue();
  try {
    const cached = sessionStorage.getItem(HUE_CACHE) ?? localStorage.getItem(HUE_CACHE);
    if (cached !== null) hue = normalizeHue(cached);
  } catch {}
  const mode = readThemeMode();
  const theme = mode === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : mode;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(tokens);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  syncStartupTheme(theme, hue);
  document.documentElement.style.backgroundColor = 'var(--ds-surface)';
}
