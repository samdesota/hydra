import {For, type JSX} from 'solid-js';
import {marked, type Token} from 'marked';
import {ConversationLink} from './conversation-link';
import {ResponseImage} from './response-image';

export function safeLink(href: string): string | undefined {
  try { const url = new URL(href); return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : undefined; }
  catch { return undefined; }
}
// Render tokens as DOM nodes. Raw HTML stays text; no HTML injection or Trusted
// Types policy is needed in the privileged Hydra shell.
function tokens(items: Token[]): JSX.Element {
  return <For each={items}>{token => {
    const children = () => tokens('tokens' in token ? token.tokens || [] : []);
    switch (token.type) {
      case 'heading': return <div role="heading" aria-level={token.depth} class={`agent-heading agent-h${token.depth}`}>{children()}</div>;
      case 'paragraph': return <p>{children()}</p>;
      case 'strong': return <strong>{children()}</strong>;
      case 'em': return <em>{children()}</em>;
      case 'del': return <del>{children()}</del>;
      case 'codespan': return <code>{token.text}</code>;
      case 'code': return <pre><code>{token.text}</code></pre>;
      case 'blockquote': return <blockquote>{children()}</blockquote>;
      case 'br': return <br/>;
      case 'hr': return <hr/>;
      case 'space': return null;
      case 'link': return <ConversationLink href={safeLink(token.href)}>{children()}</ConversationLink>;
      case 'image': return <ResponseImage src={token.href} alt={token.text}/>;
      case 'list': {
        const rows = () => <For each={token.items}>{(item: {task?: boolean; checked?: boolean; tokens: Token[]}) => <li>{item.task ? (item.checked ? '☑ ' : '☐ ') : ''}{tokens(item.tokens)}</li>}</For>;
        return token.ordered ? <ol start={token.start || 1}>{rows()}</ol> : <ul>{rows()}</ul>;
      }
      case 'table': return <div class="markdown-table" role="region" aria-label="Markdown table" tabindex="0"><table>
        <thead><tr><For each={token.header}>{(cell, index) => <th scope="col" style={{'text-align': token.align[index()] || 'left'}}>{tokens(cell.tokens)}</th>}</For></tr></thead>
        <tbody><For each={token.rows}>{row => <tr><For each={row}>{(cell, index) => <td style={{'text-align': token.align[index()] || 'left'}}>{tokens(cell.tokens)}</td>}</For></tr>}</For></tbody>
      </table></div>;
      case 'text': return token.tokens ? children() : token.text;
      default: return <span>{token.raw}</span>;
    }
  }}</For>;
}
export function Markdown(props: {text: string}) { return <div class="markdown">{tokens(marked.lexer(props.text))}</div>; }
