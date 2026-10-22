export const DEFAULT_HUE = 250;
export const HUE_KEY = 'hydra.design.hue';
export function normalizeHue(value: unknown) {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 && number <= 359 ? Math.round(number) : DEFAULT_HUE;
}
export function readLegacyHue() {
  try { return normalizeHue(localStorage.getItem(HUE_KEY)); } catch { return DEFAULT_HUE; }
}
const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
export function isWorkspaceEmoji(value: string) {
  return value === '' || (value.length <= 64 && [...segmenter.segment(value)].length === 1 &&
    /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(value));
}
