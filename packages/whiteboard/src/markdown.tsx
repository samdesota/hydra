import {For, Show, createResource, type JSX} from 'solid-js';
import {marked, type Token} from 'marked';
import {parseImageSource, type ImageResolver} from './markdown-image';

export function safeLink(href: string): string | undefined {
  try { const url = new URL(href); return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : undefined; }
  catch { return undefined; }
}
function MarkdownImage(props: {src: string; alt: string; resolve?: ImageResolver}) {
  const source = () => parseImageSource(props.src);
  const [data] = createResource(() => source()?.assetId, assetId => props.resolve?.(assetId));
  return <span class="wb-markdown-image" style={{width: `${source()?.width ?? 100}%`}}>
    <Show when={data()} fallback={<Show when={!data.loading}><span class="wb-markdown-image-missing">{props.alt || 'Image'} (image unavailable)</span></Show>}>{src => <img draggable={false} src={src()} alt={props.alt}/>}</Show>
  </span>;
}
// Render tokens as DOM nodes. Raw HTML stays text; no HTML injection or Trusted
// Types policy is needed in the privileged Hydra shell.
function tokens(items: Token[], image?: ImageResolver): JSX.Element {
  return <For each={items}>{token => {
    const children = () => tokens('tokens' in token ? token.tokens || [] : [], image);
    switch (token.type) {
      case 'heading': return <div role="heading" aria-level={token.depth} class={`wb-heading wb-h${token.depth}`}>{children()}</div>;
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
      case 'table': return <table>
        <thead><tr><For each={token.header}>{(cell, index) => <th scope="col" style={{'text-align': token.align[index()] || undefined}}>{tokens(cell.tokens, image)}</th>}</For></tr></thead>
        <tbody><For each={token.rows}>{row => <tr><For each={row}>{(cell, index) => <td style={{'text-align': token.align[index()] || undefined}}>{tokens(cell.tokens, image)}</td>}</For></tr>}</For></tbody>
      </table>;
      case 'link': return <a href={safeLink(token.href)} target="_blank" rel="noopener noreferrer">{children()}</a>;
      case 'image': return <MarkdownImage src={token.href} alt={token.text} resolve={image}/>;
      case 'list': {
        const rows = () => <For each={token.items}>{(item: {task?: boolean; checked?: boolean; tokens: Token[]}) => <li>{item.task ? (item.checked ? '☑ ' : '☐ ') : ''}{tokens(item.tokens, image)}</li>}</For>;
        return token.ordered ? <ol start={token.start || 1}>{rows()}</ol> : <ul>{rows()}</ul>;
      }
      case 'text': return token.tokens ? children() : token.text;
      default: return <span>{token.raw}</span>;
    }
  }}</For>;
}
export function Markdown(props: {text: string; resolveImage?: ImageResolver}) { return <div class="wb-markdown">{tokens(marked.lexer(props.text), props.resolveImage)}</div>; }
