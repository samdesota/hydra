import {createEffect, createSignal, onCleanup} from 'solid-js';
export type ThemeMode = 'light' | 'dark' | 'system';
export const THEME_KEY = 'hydra.design.theme';
import {DEFAULT_HUE, HUE_KEY} from '../workspace-appearance';
export {DEFAULT_HUE, HUE_KEY} from '../workspace-appearance';
export function readThemeMode(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {}
  return 'system';
}
export function createTheme(target: HTMLElement = document.documentElement, workspaceHue?: () => number) {
  const media = matchMedia('(prefers-color-scheme: dark)');
  let savedHue = DEFAULT_HUE;
  try {
    const stored = localStorage.getItem(HUE_KEY);
    const value = stored?.trim() ? Number(stored) : NaN;
    if (Number.isFinite(value) && value >= 0 && value <= 359) savedHue = Math.round(value);
  } catch {}
  const [hue, setHue] = createSignal(savedHue);
  const [mode, setMode] = createSignal<ThemeMode>(readThemeMode());
  const [resolved, setResolved] = createSignal<'light' | 'dark'>('light');
  const apply = () => {
    const value = mode() === 'system' ? (media.matches ? 'dark' : 'light') : mode() as 'light' | 'dark';
    setResolved(value);
    target.dataset.theme = value;
    target.style.colorScheme = value;
    target.style.setProperty('--ds-hue', String(workspaceHue ? workspaceHue() : hue()));
  };
  createEffect(apply);
  media.addEventListener('change', apply);
  const changed = (event: StorageEvent) => {
    if (event.storageArea !== localStorage) return;
    if (event.key === THEME_KEY || event.key === null) {
      const value = localStorage.getItem(THEME_KEY);
      setMode(value === 'light' || value === 'dark' ? value : 'system');
    }
    if (event.key === HUE_KEY || event.key === null) {
      const stored = localStorage.getItem(HUE_KEY);
      const value = stored?.trim() ? Number(stored) : NaN;
      setHue(Number.isFinite(value) && value >= 0 && value <= 359 ? Math.round(value) : DEFAULT_HUE);
    }
    apply();
  };
  window.addEventListener('storage', changed);
  onCleanup(() => {
    media.removeEventListener('change', apply);
    window.removeEventListener('storage', changed);
  });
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
