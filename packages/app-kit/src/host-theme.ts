import {applyTheme} from '../ui/theme.ts';
export type HostTheme = {mode: 'light' | 'dark'; hue: number};
// Hydra's resolved theme for an app document. The host sends it on connect and
// whenever it changes; @hydra/app-kit/ui tokens follow data-theme and --ds-hue.
export function hostTheme(value: unknown): HostTheme | undefined {
  if (!value || typeof value !== 'object') return;
  const {mode, hue} = value as {mode?: unknown; hue?: unknown};
  if (mode !== 'light' && mode !== 'dark') return;
  return {mode, hue: typeof hue === 'number' && Number.isFinite(hue) ? Math.round(Math.max(0, Math.min(359, hue))) : 250};
}
export function applyHostTheme(value: unknown) {
  const theme = hostTheme(value);
  if (theme) applyTheme(theme);
}
/** Reads the shell theme around an element (inside or outside a shadow root). */
export function readHostTheme(element: Element): HostTheme {
  const root = element.getRootNode(), host = root instanceof ShadowRoot ? root.host as HTMLElement : undefined;
  const scoped = element.closest<HTMLElement>('[data-theme]')?.dataset.theme;
  const mode = scoped || host?.dataset.theme || document.documentElement.dataset.theme;
  const hue = Number.parseFloat(getComputedStyle(element).getPropertyValue('--ds-hue'));
  return {mode: mode === 'dark' ? 'dark' : 'light', hue: Number.isFinite(hue) ? hue : 250};
}
