// Runs only inside the sandboxed preview. The parent validates the sending frame.
export function withPreviewLinks(code: string) {
  return `<script>
// Sandboxed previews do not own a browser viewport; don't let pinch zoom the shell.
addEventListener('wheel', event => {if (event.ctrlKey) event.preventDefault();}, {passive: false});
for (const type of ['keydown', 'keyup']) addEventListener(type, event => {
  parent.postMessage({type: 'hydra-whiteboard-command', held: event.metaKey}, '*');
}, true);
addEventListener('blur', () => parent.postMessage({type: 'hydra-whiteboard-command', held: false}, '*'));
const openWhiteboardLink = event => {
  if (event.type === 'auxclick' && event.button !== 1) return;
  const link = event.composedPath().find(node => node instanceof HTMLAnchorElement);
  if (!link) return;
  let url; try { url = new URL(link.href); } catch { return; }
  if (!['http:', 'https:'].includes(url.protocol)) return;
  event.preventDefault(); event.stopImmediatePropagation();
  const rect = link.getBoundingClientRect();
  parent.postMessage({type: 'hydra-whiteboard-link', url: url.href,
    x: event.detail ? event.clientX : rect.left,
    y: event.detail ? event.clientY : rect.bottom}, '*');
};
addEventListener('click', openWhiteboardLink, true);
addEventListener('auxclick', openWhiteboardLink, true);
</script>${code}`;
}
