import {createSignal, onCleanup} from 'solid-js';
export type ThemeMode = 'light' | 'dark' | 'system';
export const THEME_KEY = 'hydra.design.theme';
export const HUE_KEY = 'hydra.design.hue';
export const DEFAULT_HUE = 250;
export function createTheme() {
  const media = matchMedia('(prefers-color-scheme: dark)');
  let saved: string | null = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch {}
  let savedHue = DEFAULT_HUE;
  try {
    const stored = localStorage.getItem(HUE_KEY);
    const value = stored?.trim() ? Number(stored) : NaN;
    if (Number.isFinite(value) && value >= 0 && value <= 359) savedHue = Math.round(value);
  } catch {}
  const [hue, setHue] = createSignal(savedHue);
  const [mode, setMode] = createSignal<ThemeMode>(saved === 'light' || saved === 'dark' ? saved : 'system');
  const [resolved, setResolved] = createSignal<'light' | 'dark'>('light');
  const apply = () => {
    const value = mode() === 'system' ? (media.matches ? 'dark' : 'light') : mode() as 'light' | 'dark';
    setResolved(value);
    document.documentElement.dataset.theme = value;
    document.documentElement.style.colorScheme = value;
    document.documentElement.style.setProperty('--ds-hue', String(hue()));
  };
  apply();
  media.addEventListener('change', apply);
  onCleanup(() => media.removeEventListener('change', apply));
  return {mode, resolved, hue, setHue(value: number) {
    if (!Number.isFinite(value)) return;
    const next = Math.round(Math.max(0, Math.min(359, value)));
    setHue(next); apply();
    try { localStorage.setItem(HUE_KEY, String(next)); } catch {}
  }, setMode(value: ThemeMode) {
    setMode(value); apply();
    try { localStorage.setItem(THEME_KEY, value); } catch {}
  }};
}
