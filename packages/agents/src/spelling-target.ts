export type SpellingCheck = (word: string, context: string, signal: AbortSignal) => Promise<string[]>;
export type SpellingSelection = {word: string; context: string; replace(value: string): void};

declare global {
  interface Document {hydraHasSpellingMarker?: (range: Range) => boolean}
}

// Fail closed on older native builds, correct words and pending spellchecking.
// Each editor supplies its own range and undo-aware replacement operation.
export function hasSpellingMarker(range: Range): boolean {
  return range.startContainer.ownerDocument?.hydraHasSpellingMarker?.(range) === true;
}

export function markedSpellingSelection(range: Range, replace: (value: string) => void): SpellingSelection | undefined {
  if (!hasSpellingMarker(range)) return;
  const word = range.toString();
  if (!word || word.length > 100) return;
  const text = range.commonAncestorContainer.textContent || word;
  const offset = Math.max(0, text.indexOf(word));
  return {word, context: text.slice(Math.max(0, offset - 180), offset + word.length + 180), replace};
}
