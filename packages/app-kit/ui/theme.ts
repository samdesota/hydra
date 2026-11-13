// Light/dark and hue for app documents. Without an explicit theme, tokens.css
// follows the OS preference. Hydra will call this with its own theme so apps
// match the shell (and switch live when it changes).
export type AppTheme = {mode: 'light' | 'dark' | 'system'; hue?: number};
export const DEFAULT_HUE = 250;
export function applyTheme(theme: AppTheme, target: HTMLElement = document.documentElement) {
  if (theme.mode === 'system') delete target.dataset.theme;
  else target.dataset.theme = theme.mode;
  const hue = Number.isFinite(theme.hue) ? Math.round(Math.max(0, Math.min(359, theme.hue!))) : DEFAULT_HUE;
  target.style.setProperty('--ds-hue', String(hue));
}
