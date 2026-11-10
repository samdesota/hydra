import {createHighlighterCoreSync, type HighlighterCore} from 'shiki/core';
import {createJavaScriptRegexEngine} from 'shiki/engine/javascript';
import theme from 'shiki/themes/github-dark-dimmed.mjs';
import typescript from 'shiki/langs/typescript.mjs';
import tsx from 'shiki/langs/tsx.mjs';
import javascript from 'shiki/langs/javascript.mjs';
import json from 'shiki/langs/json.mjs';
import css from 'shiki/langs/css.mjs';
import html from 'shiki/langs/html.mjs';
import markdown from 'shiki/langs/markdown.mjs';
import shellscript from 'shiki/langs/shellscript.mjs';
import python from 'shiki/langs/python.mjs';
import yaml from 'shiki/langs/yaml.mjs';
import diff from 'shiki/langs/diff.mjs';
import {patchLines} from './diff-ranges.ts';

export type Token = {content: string; color?: string; fontStyle?: number};
/** Tokens keyed by `old:<line>` / `new:<line>`, matching DiffLine numbers. */
export type PatchTokens = Map<string, Token[]>;

const extensions: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx', jsx: 'tsx',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', json: 'json', css: 'css',
  html: 'html', htm: 'html', md: 'markdown', sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript',
  py: 'python', yml: 'yaml', yaml: 'yaml', patch: 'diff', diff: 'diff',
};
// Large patches stay plain so a five-second live refresh never blocks the UI.
export const maxHighlightedLines = 4000;
const maxLineLength = 1000;

export function languageFor(path: string): string | undefined {
  const name = path.split('/').pop()?.toLowerCase() || '';
  if (/^(\.?(bash|zsh)rc|\.?profile)$/.test(name)) return 'shellscript';
  const dot = name.lastIndexOf('.');
  return dot > 0 || (dot === 0 && name.length > 1) ? extensions[name.slice(dot + 1)] : undefined;
}

let highlighter: HighlighterCore | undefined;
function getHighlighter() {
  return highlighter ??= createHighlighterCoreSync({
    themes: [theme], langs: [typescript, tsx, javascript, json, css, html, markdown, shellscript, python, yaml, diff],
    engine: createJavaScriptRegexEngine({forgiving: true}),
  });
}

const cache = new Map<string, PatchTokens | null>();
const cacheLimit = 200;

/**
 * Tokenizes each hunk's old and new sides as continuous code, so multi-line
 * strings and comments inside a hunk colour correctly. Returns null when the
 * language is unknown, the patch is binary/oversized, or tokenizing fails.
 */
export function highlightPatch(path: string, patch: string): PatchTokens | null {
  const key = path + '\0' + patch;
  if (cache.has(key)) return cache.get(key)!;
  const result = tokenize(path, patch);
  if (cache.size >= cacheLimit) cache.delete(cache.keys().next().value!);
  cache.set(key, result);
  return result;
}

function tokenize(path: string, patch: string): PatchTokens | null {
  const lang = languageFor(path);
  if (!lang || !patch) return null;
  const lines = patchLines(patch);
  if (lines.length > maxHighlightedLines) return null;
  const hunks = new Map<number, {old: {text: string[]; numbers: string[]}; new: {text: string[]; numbers: string[]}}>();
  for (const line of lines) {
    if (line.kind === 'hunk' || (!line.old && !line.new)) continue;
    let hunk = hunks.get(line.hunk);
    if (!hunk) hunks.set(line.hunk, hunk = {old: {text: [], numbers: []}, new: {text: [], numbers: []}});
    const text = line.text.slice(1);
    if (line.old) {hunk.old.text.push(text); hunk.old.numbers.push(line.old);}
    if (line.new) {hunk.new.text.push(text); hunk.new.numbers.push(line.new);}
  }
  if (!hunks.size) return null;
  const tokens: PatchTokens = new Map();
  try {
    const shiki = getHighlighter();
    for (const hunk of hunks.values()) for (const side of ['old', 'new'] as const) {
      const {text, numbers} = hunk[side];
      if (!text.length) continue;
      // Overlong lines (minified code) are left plain; tokenizing them is slow.
      const source = text.map(row => row.length > maxLineLength ? '' : row);
      const rows = shiki.codeToTokensBase(source.join('\n'), {lang, theme: theme.name!});
      numbers.forEach((number, index) => {
        if (source[index] !== text[index]) return;
        tokens.set(`${side}:${number}`, (rows[index] || []).map(({content, color, fontStyle}) => ({content, color, fontStyle})));
      });
    }
  } catch {
    return null;
  }
  return tokens;
}

/** Tokens for a rendered diff line, or undefined when it should stay plain. */
export function lineTokens(tokens: PatchTokens | null | undefined, line: {kind: string; old: string; new: string}) {
  if (!tokens || line.kind === 'hunk') return undefined;
  return line.kind === 'remove' ? tokens.get(`old:${line.old}`) : tokens.get(`new:${line.new}`);
}
