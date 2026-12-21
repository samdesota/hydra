import {Show, createSignal, type JSX} from 'solid-js';
import {Button, Dialog} from './design-system';

export type CodeConsentRequest = {
  title: string;
  /** What will run, and where it comes from. */
  detail: JSX.Element;
  confirm: string;
  run: () => void;
  cancel?: () => void;
};
// App and module server code is not sandboxed. Every install, update and
// automatic-update opt-in goes through this step, and only its confirm button
// sends the worker the consent it requires.
export function createCodeConsent() {
  const [request, setRequest] = createSignal<CodeConsentRequest>();
  // `close` also fires after confirming; only an unanswered request is cancelled.
  const settle = (confirmed: boolean) => {
    const current = request(); if (!current) return;
    setRequest(undefined);
    if (confirmed) current.run(); else current.cancel?.();
  };
  const view = () => <Dialog id="hydra-code-consent" open={!!request()} onClose={() => settle(false)} title={request()?.title}>
    <Show when={request()}>{current => <div class="code-consent">
      <div class="code-consent-source">{current().detail}</div>
      <p><strong>This runs code with your user permissions.</strong> It is not sandboxed: it can read and change your files, run programs and use the network. Continue only if you trust it.</p>
      <div class="code-consent-actions"><Button autofocus onClick={() => settle(false)}>Cancel</Button><Button variant="primary" onClick={() => settle(true)}>{current().confirm}</Button></div>
    </div>}</Show>
  </Dialog>;
  return {ask: setRequest as (request: CodeConsentRequest) => void, view};
}
