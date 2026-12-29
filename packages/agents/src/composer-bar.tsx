import {Show, type JSX} from 'solid-js';
import {ApprovalMode, type ApprovalModeValue} from './approval-mode';
import {MoreMenu} from './more-menu';

// The row under every agent composer: the new-tab launcher, a conversation's
// start state, and an active conversation. Sharing it keeps the pills from
// shifting when the first message is sent.
export function ComposerBar(props: {
  /** Model pill or picker, shown first inside the model and approvals group. */
  model: JSX.Element;
  approval?: {value: ApprovalModeValue; disabled?: boolean; onChange: (value: ApprovalModeValue) => void};
  /** The + menu (files, and folders before a session starts) and any folder pills. */
  context: JSX.Element;
  /** Absent where Hydra has no integration to offer (./integrations.ts). */
  integrations?: {count: number; open: () => void};
  status?: string;
  /** The send or stop button; the new-tab launcher starts agents from its results instead. */
  children?: JSX.Element;
}) {
  return <div class="composer-bar">
    <div class="pill-group" role="group" aria-label="Model and approvals">
      {props.model}
      <Show when={props.approval}>{approval => <ApprovalMode compact value={approval().value} disabled={approval().disabled} onChange={approval().onChange}/>}</Show>
    </div>
    {props.context}
    <Show when={props.integrations}>{integrations => <MoreMenu label="More options" items={[{label: 'Integrations', icon: 'grid', detail: integrations().count ? `${integrations().count} on` : undefined, onSelect: () => integrations().open()}]}/>}</Show>
    <span class="composer-status">{props.status}</span>
    {props.children}
  </div>;
}
