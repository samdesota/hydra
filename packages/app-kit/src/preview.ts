import type {AppConnection} from './client';
// Diagnostics come from this app's own isolated document, never the shell.
export function reportPreview(connection: AppConnection) {
  const errors: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const controls = [...document.querySelectorAll('button,input,textarea,select')].slice(0, 80).map(element => ({
        tag: element.tagName.toLowerCase(), name: (element.getAttribute('name') || '').slice(0, 200),
        label: (element.getAttribute('aria-label') || element.textContent?.trim() || '').slice(0, 200),
      }));
      void connection.call('preview.report', {text: document.body.innerText.slice(0, 12000), controls, errors: errors.slice(-10)}).catch(() => {});
    }, 150);
  };
  const error = (value: unknown) => {errors.push(String(value).slice(0, 1000)); send();};
  addEventListener('error', event => error(event.message));
  addEventListener('unhandledrejection', event => error(event.reason));
  new MutationObserver(send).observe(document.body, {childList: true, subtree: true, characterData: true});
  send();
}
