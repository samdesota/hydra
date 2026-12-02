import {Show, createResource, createSignal} from 'solid-js';
import {previewUrl, type Board, type Card} from './model';
import type {FileResolver} from './files';
import {withPreviewLinks} from './preview-links';

// Runs entirely inside the existing opaque-origin sandbox. The parent sends a
// one-time snapshot of ONLY this widget's attachments, never a file capability.
// Runtime data URLs preserve bytes and avoid both saved-HTML and URL-query limits.
function widgetRuntime() {
  function receive(event: MessageEvent) {
    if (event.source !== parent || event.data?.type !== 'hydra-widget-files') return;
    removeEventListener('message', receive);
    const {code, files} = event.data as {code: string; files: Record<string, string>};
    const base = 'https://widget.invalid/';
    const key = (value: string, from = '') => {
      const url = new URL(value, base + from);
      if (url.origin !== new URL(base).origin || url.search || url.hash) throw new Error('Only attached widget files are available: ' + value);
      return decodeURIComponent(url.pathname.slice(1));
    };
    const file = (value: string, from = '') => {
      const name = key(value, from);
      if (!Object.hasOwn(files, name)) throw new Error('Missing widget attachment: ' + name);
      return files[name];
    };
    const bytes = (data: string) => Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), character => character.charCodeAt(0));
    const text = (data: string) => new TextDecoder().decode(bytes(data));
    const css = (value: string, from = '') => {
      if (/@import\b/i.test(value)) throw new Error('CSS @import is unsupported; attach styles with link elements');
      return value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi, (_match, a, b, c) => {
        const url = (a ?? b ?? c).trim();
        return `url("${url.startsWith('data:') ? url : file(url, from)}")`;
      });
    };
    const resolveImages = (root: ParentNode) => {
      for (const element of root.querySelectorAll('img[src],source[src],input[type=image][src]')) {
        const src = element.getAttribute('src')!;
        if (!src.startsWith('data:')) element.setAttribute('src', file(src));
      }
      for (const element of root.querySelectorAll('[srcset]')) {
        const value = element.getAttribute('srcset')!;
        // Already-resolved data URLs contain commas. Do not tokenize them again.
        if (value.startsWith('data:')) continue;
        element.setAttribute('srcset', value.split(',').map(entry => {
          const [src, ...descriptor] = entry.trim().split(/\s+/); return [file(src), ...descriptor].join(' ');
        }).join(', '));
      }
      for (const element of root.querySelectorAll('[style]')) {
        const original = element.getAttribute('style')!, resolved = css(original);
        if (original !== resolved) element.setAttribute('style', resolved);
      }
    };
    Object.defineProperty(window, 'hydraFiles', {value: Object.freeze({url: (name: string) => file(name)}), configurable: true});
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : undefined;
      const method = init?.method || request?.method || 'GET';
      if (!['GET', 'HEAD'].includes(method.toUpperCase())) throw new Error('Attached files are read only');
      const data = file(request?.url || String(input));
      return new Response(method.toUpperCase() === 'HEAD' ? null : bytes(data), {headers: {'Content-Type': data.slice(5, data.indexOf(';'))}});
    };
    try {
      const doc = new DOMParser().parseFromString(code, 'text/html');
      for (const element of doc.querySelectorAll('base')) element.remove();
      resolveImages(doc);
      for (const element of doc.querySelectorAll('link[rel=stylesheet]')) {
        const href = element.getAttribute('href')!, data = file(href);
        if (!data.startsWith('data:text/css;')) throw new Error('Stylesheets must be CSS files');
        const style = doc.createElement('style'); style.textContent = css(text(data), key(href)); element.replaceWith(style);
      }
      for (const element of doc.querySelectorAll('style')) element.textContent = css(element.textContent || '');
      for (const element of doc.querySelectorAll('script[src]')) {
        if (element.getAttribute('type') === 'module') throw new Error('Attached module scripts are unsupported; use classic scripts');
        const data = file(element.getAttribute('src')!);
        if (!data.startsWith('data:text/javascript;')) throw new Error('Scripts must be JavaScript files');
        element.removeAttribute('src'); element.removeAttribute('integrity');
        element.textContent = text(data).replace(/<\/script/gi, '<\\/script');
        if (element.hasAttribute('defer')) {element.removeAttribute('defer'); doc.body.append(element);}
      }
      document.open(); document.write('<!doctype html>' + doc.documentElement.outerHTML); document.close();
      // Templates rendered by widget scripts use the same relative image paths.
      // Observing only image/style attributes avoids reacting to unrelated UI state.
      const observer = new MutationObserver(() => {
        try {resolveImages(document);}
        catch (error) {
          observer.disconnect();
          const alert = document.createElement('p'); alert.setAttribute('role', 'alert');
          alert.textContent = error instanceof Error ? error.message : String(error); document.body.append(alert);
        }
      });
      resolveImages(document);
      observer.observe(document, {subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'srcset', 'style']});
    } catch (error) {
      document.body.textContent = error instanceof Error ? error.message : String(error);
      document.body.setAttribute('role', 'alert');
    }
  }
  addEventListener('message', receive);
}
export const widgetBootstrap = `<script>(${widgetRuntime.toString()})()</script>`;

export function Widget(props: {card: Card; board: Board; resolveFile?: FileResolver; previewSource?: (code: string) => string}) {
  const [snapshot] = createResource(() => JSON.stringify([props.card.content, props.card.files,
    props.card.files?.map(file => props.board.assets.find(asset => asset.id === file.assetId))]), async () => {
    const code = withPreviewLinks(props.card.content), files: Record<string, string> = {};
    for (const entry of props.card.files || []) {
      const asset = props.board.assets.find(asset => asset.id === entry.assetId);
      const data = asset?.data || await props.resolveFile?.(entry.assetId);
      if (!data) throw new Error('Unable to load attached file: ' + entry.path);
      files[entry.path] = data;
    }
    return {code, files};
  });
  // The snapshot whose frame navigated away; a new snapshot loads a new frame.
  const [navigated, setNavigated] = createSignal<object>();
  const away = () => !!navigated() && navigated() === snapshot();
  return <Show when={!snapshot.error && !away()} fallback={<div role="alert">{away() ? 'The preview navigated away. Edit the card to reload it.' : String(snapshot.error?.message || snapshot.error)}</div>}>
    <Show when={snapshot()} keyed>{value => {
      // Each frame gets this snapshot once, on its first load. The bootstrap's
      // document.open/close fires a second load. Any later load is a reload or
      // a navigation by the card's own code, which must not receive the files.
      let loads = 0;
      return <iframe title="Interactive code preview" sandbox="allow-scripts" referrerpolicy="no-referrer"
        src={(props.previewSource || previewUrl)(Object.keys(value.files).length ? widgetBootstrap : value.code)}
        onLoad={event => {
          if (!Object.keys(value.files).length) return;
          if (++loads === 1) event.currentTarget.contentWindow?.postMessage({type: 'hydra-widget-files', ...value}, '*');
          else if (loads > 2) setNavigated(value);
        }}/>;
    }}</Show>
  </Show>;
}
