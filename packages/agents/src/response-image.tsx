import {Match, Show, Switch, createContext, createResource, createSignal, useContext} from 'solid-js';
import {api} from './client';
import {Lightbox} from './attachments';
import {ConversationLink} from './conversation-link';

// Markdown images in agent output. WebUI renderers cannot request web URLs, so
// web images go through chrome://image (Chromium's SanitizedImageSource): the
// browser fetches them without cookies and serves a re-encoded copy. The page
// cannot read files, so local paths are read by the agent worker, which allows
// only the conversation's folders, and shown as data: URLs.
const inlineImage = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/;
// SanitizedImageSource decodes at most 2048 characters of its url parameter.
const MAX_WEB_IMAGE_URL = 2000;
export function webImage(src: string) {
  try {
    const url = new URL(src);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > MAX_WEB_IMAGE_URL) return undefined;
    return url.href;
  } catch {return undefined;}
}
const sanitized = (href: string) => `chrome://image/?url=${encodeURIComponent(href)}`;
const resolved = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
export function sessionImageLoader(sessionId: string) {
  return (src: string) => {
    const key = `${sessionId}\n${src}`;
    const hit = resolved.get(key);
    if (hit) return Promise.resolve(hit);
    if (!pending.has(key)) pending.set(key, api<{mimeType: string; base64: string}>(`/sessions/${sessionId}/images`, {src})
      .then(image => {const url = `data:${image.mimeType};base64,${image.base64}`; resolved.set(key, url); return url;})
      .finally(() => pending.delete(key)));
    return pending.get(key)!;
  };
}
// Synchronous lookup, so re-lexing a streaming answer never flashes a placeholder.
function immediate(sessionId: string | undefined, src: string) {
  if (inlineImage.test(src)) return src;
  const web = webImage(src);
  if (web) return sanitized(web);
  return (sessionId === undefined ? undefined : resolved.get(`${sessionId}\n${src}`));
}
export const ResponseImageContext = createContext<{sessionId: string; load: (src: string) => Promise<string>}>();

export function ResponseImage(props: {src: string; alt: string}) {
  const context = useContext(ResponseImageContext);
  const label = () => props.alt || 'Image';
  const [url] = createResource(() => props.src, async src => {
    const ready = immediate(context?.sessionId, src);
    if (ready) return ready;
    if (!context) throw new Error('Images are not available here.');
    return context.load(src);
  }, {initialValue: immediate(context?.sessionId, props.src)});
  const [broken, setBroken] = createSignal(false);
  const [viewing, setViewing] = createSignal(false);
  const link = () => webImage(props.src);
  return <Switch>
    <Match when={!broken() && url.state !== 'errored' && url()}>{value => <>
      <button type="button" class="response-image" aria-label={`View image: ${label()}`} title={props.alt || undefined} onClick={() => setViewing(true)}>
        <img src={value()} alt={props.alt} referrerPolicy="no-referrer" onError={() => setBroken(true)}/>
      </button>
      <Show when={viewing()}><Lightbox images={[{name: label(), url: () => Promise.resolve(value())}]} index={0} onClose={() => setViewing(false)}/></Show>
    </>}</Match>
    <Match when={broken() || url.state === 'errored'}>
      <span class="response-image-missing" title={url.state === 'errored' ? String(url.error?.message || url.error) : 'Could not load this image.'}>
        <Show when={link()} fallback={label()}>{href => <ConversationLink href={href()}>{label()}</ConversationLink>}</Show>
      </span>
    </Match>
    <Match when={true}><span class="response-image-loading" role="img" aria-label={`Loading image: ${label()}`}>{label()}</span></Match>
  </Switch>;
}
