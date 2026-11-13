// Light/dark and hue for app documents. Hydra sends its resolved theme to every
// app (see src/host-theme.ts); the tokens follow data-theme and --ds-hue on <html>.
export type AppTheme = {mode: 'light' | 'dark' | 'system'; hue?: number};
export const DEFAULT_HUE = 250;
export function applyTheme(theme: AppTheme, target: HTMLElement = document.documentElement) {
  const mode = theme.mode === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme.mode;
  target.dataset.theme = mode;
  const hue = Number.isFinite(theme.hue) ? Math.round(Math.max(0, Math.min(359, theme.hue!))) : DEFAULT_HUE;
  target.style.setProperty('--ds-hue', String(hue));
}
