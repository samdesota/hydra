// Split pane widths are fractions of the content area that always sum to 1.
export const MIN_PANE_WIDTH = 240;

export const equalFractions = (count: number) => Array.from({length: count}, () => 1 / count);

/** Fractions to use for `count` panes: saved ones when they still fit, otherwise equal shares. */
export function paneFractions(saved: number[] | undefined, count: number) {
  return saved?.length === count ? saved : equalFractions(count);
}

/** Left edge of each pane, as a fraction of the content area. */
export const paneOffsets = (fractions: number[]) => fractions.map((_, i) => fractions.slice(0, i).reduce((sum, value) => sum + value, 0));

/** Move the divider after pane `divider` by `delta` pixels, resizing only its two neighbours. */
export function resizePanes(fractions: number[], divider: number, delta: number, total: number, minimum = MIN_PANE_WIDTH) {
  if (divider < 0 || divider >= fractions.length - 1 || !(total > 0)) return fractions;
  const pair = fractions[divider] + fractions[divider + 1];
  // Narrow windows cannot honour the minimum for both panes; split the pair evenly at most.
  const floor = Math.min(minimum / total, pair / 2);
  const left = Math.max(floor, Math.min(pair - floor, fractions[divider] + delta / total));
  const next = [...fractions];
  next[divider] = left;
  next[divider + 1] = pair - left;
  return next;
}
