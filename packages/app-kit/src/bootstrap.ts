import {portConnection} from './port.ts';
import {captureConsole, reportPreview, runPreviewAction} from './preview.ts';
import {enableAppForms} from './forms.ts';
import {enableAppLinks} from './links.ts';
import {applyHostTheme} from './host-theme.ts';
// This entry is prepended to each app bundle, inside its opaque-origin frame.
// App frames do not own a browser viewport: an uncancelled trackpad pinch
// (ctrl+wheel) would zoom the whole shell. Cancel only the default, before app
// code can stop the event, so app canvases still receive it and zoom themselves.
addEventListener('wheel', event => {if (event.ctrlKey) event.preventDefault();}, {capture: true, passive: false});
addEventListener('message', function receive(event: MessageEvent) {
  if (event.source !== parent || event.data?.type !== 'hydra-app-connect' || !event.ports[0]) return;
  removeEventListener('message', receive);
  enableAppForms();
  applyHostTheme(event.data.theme);
  const port = event.ports[0];
  const connection = portConnection(port, event.data.manifest, event.data.id, event.data.route);
  // In-app links become route changes for HydraRouter; web links open tabs.
  enableAppLinks(url => port.postMessage({type: 'open-link', url}), path => connection.navigate(path));
  Object.defineProperty(window, 'hydraAppConnection', {value: connection});
  captureConsole(connection);
  // Host-only channel (the port is never exposed to app code): the hidden
  // preview renderer drives interactions and waits for the UI to settle.
  const forward = port.onmessage!;
  port.onmessage = event => {
    if (event.data?.type !== 'preview-action') return forward.call(port, event);
    const {id, action} = event.data;
    // Snapshots and probes carry the app's current route, which the host learns only after a debounce.
    void Promise.resolve().then(() => runPreviewAction(action)).then(value => ['snapshot', 'probe'].includes(action?.type) && value ? {...value, route: connection.currentRoute()} : value).then(result => port.postMessage({type: 'preview-action-result', id, result}),
      (error: unknown) => port.postMessage({type: 'preview-action-result', id, error: error instanceof Error ? error.message : String(error)}));
  };
  reportPreview(window.hydraAppConnection!, () => port.postMessage({type: 'settled'}));
  const style = document.createElement('style'); style.textContent = event.data.css; document.head.append(style);
  const script = document.createElement('script'); script.type = 'module'; script.textContent = event.data.code; document.body.append(script);
});
