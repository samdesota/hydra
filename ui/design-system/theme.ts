import {createSignal, onCleanup} from 'solid-js';
export type ThemeMode = 'light' | 'dark' | 'system';
export const THEME_KEY = 'hydra.design.theme';
export function createTheme() {
  const media = matchMedia('(prefers-color-scheme: dark)');
  let saved: string | null = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch {}
  const [mode, setMode] = createSignal<ThemeMode>(saved === 'light' || saved === 'dark' ? saved : 'system');
  const [resolved, setResolved] = createSignal<'light' | 'dark'>('light');
  const apply = () => {
    const value = mode() === 'system' ? (media.matches ? 'dark' : 'light') : mode() as 'light' | 'dark';
    setResolved(value);
    document.documentElement.dataset.theme = value;
    document.documentElement.style.colorScheme = value;
  };
  apply();
  media.addEventListener('change', apply);
  onCleanup(() => media.removeEventListener('change', apply));
  return {mode, resolved, setMode(value: ThemeMode) {
    setMode(value); apply();
    try { localStorage.setItem(THEME_KEY, value); } catch {}
  }};
}
