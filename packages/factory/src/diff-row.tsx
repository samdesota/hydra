import {For, Show} from 'solid-js';
import type {DiffLine} from './diff-ranges';
import {lineTokens, type PatchTokens, type Token} from './diff-highlight';

const tokenStyle = (token: Token) => ({
  color: token.color,
  'font-style': token.fontStyle && token.fontStyle & 1 ? 'italic' : undefined,
  'font-weight': token.fontStyle && token.fontStyle & 2 ? 'bold' : undefined,
});

/** One diff line. Tokens render as text nodes, so patch content is never parsed as HTML. */
export function DiffRow(props: {line: DiffLine; tokens?: PatchTokens | null; ref?: (element: HTMLDivElement) => void; focusable?: boolean}) {
  const tokens = () => lineTokens(props.tokens, props.line);
  return <div class={`diff-line ${props.line.kind}`} tabindex={props.focusable ? -1 : undefined} ref={props.ref}>
    <span>{props.line.old}</span><span>{props.line.new}</span>
    <Show when={tokens()} fallback={<code>{props.line.text || ' '}</code>}>{list => <code class="highlighted"><span class="diff-prefix">{props.line.text[0]}</span><For each={list()}>{token => <span style={tokenStyle(token)}>{token.content}</span>}</For></code>}</Show>
  </div>;
}
