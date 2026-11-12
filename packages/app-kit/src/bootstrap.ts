import {portConnection} from './port.ts';
import {reportPreview} from './preview.ts';
import {enableAppForms} from './forms.ts';
// This entry is prepended to each app bundle, inside its opaque-origin frame.
addEventListener('message', function receive(event: MessageEvent) {
  if (event.source !== parent || event.data?.type !== 'hydra-app-connect' || !event.ports[0]) return;
  removeEventListener('message', receive);
  enableAppForms();
  Object.defineProperty(window, 'hydraAppConnection', {value: portConnection(event.ports[0], event.data.manifest, event.data.id)});
  reportPreview(window.hydraAppConnection!);
  const style = document.createElement('style'); style.textContent = event.data.css; document.head.append(style);
  const script = document.createElement('script'); script.type = 'module'; script.textContent = event.data.code; document.body.append(script);
});
