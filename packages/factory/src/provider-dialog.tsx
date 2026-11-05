import {onMount, onCleanup} from 'solid-js';
export type AgentProvider = 'codex' | 'claude';
export function ProviderDialog(props: {choose: (provider: AgentProvider) => void; close: () => void}) {
  let dialog!: HTMLDialogElement;
  onMount(() => dialog.showModal());
  onCleanup(() => dialog.close());
  return <dialog ref={dialog} class="provider-dialog" aria-labelledby="provider-title" onKeyDown={event => event.stopPropagation()} onCancel={props.close} onClick={event => {if (event.target === dialog) props.close();}}>
    <div class="provider-dialog-content">
      <h2 id="provider-title">Choose an agent</h2>
      <p>Start a planning session for this task.</p>
      <div class="provider-options">
        <button type="button" onClick={() => props.choose('codex')}><strong>Codex</strong><span>OpenAI · Codex CLI</span></button>
        <button type="button" onClick={() => props.choose('claude')}><strong>Claude</strong><span>Anthropic · Claude Code</span></button>
      </div>
      <p class="provider-help">Uses the selected CLI’s local installation and sign-in.</p>
      <button type="button" class="button" onClick={props.close}>Cancel</button>
    </div>
  </dialog>;
}
