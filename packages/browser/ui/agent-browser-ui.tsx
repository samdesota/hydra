import {Show} from 'solid-js';
import {Button, Dialog} from './design-system';
import type {ControlledTab, PermissionRequest} from './agent-browser';

/** A pointer with a spark: an agent is operating this tab. */
export function AgentControlIcon(props: {size?: number}) {
  return <svg class="agent-control-icon" width={props.size || 14} height={props.size || 14} viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 2.2v10.3l2.9-2.7 1.8 4.1 1.7-.8-1.8-4h4z" fill="currentColor"/>
    <path d="M12.6 1.2l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z" fill="currentColor"/>
  </svg>;
}

/** Shown in a controlled tab's toolbar; Stop returns control to the user. */
export function AgentControlPill(props: {control: ControlledTab; stop: () => void}) {
  return <div class="agent-control-pill" classList={{acting: props.control.acting}} role="status"
    title={`${props.control.agent} can read and operate this tab until you stop it.`}>
    <AgentControlIcon/>
    <span class="agent-control-label">{props.control.acting ? 'Agent is using this tab' : 'Agent controls this tab'}</span>
    <button type="button" class="agent-control-stop" onClick={() => props.stop()} aria-label={`Stop ${props.control.agent} from controlling this tab`}>Stop</button>
  </div>;
}

export function AgentPermissionDialog(props: {request?: PermissionRequest & {answer: (allowed: boolean) => void}}) {
  return <Show when={props.request} keyed>{request => {
    let answered = false;
    const answer = (allowed: boolean) => {if (answered) return; answered = true; request.answer(allowed);};
    return <Dialog open onClose={() => answer(false)} title={<span class="agent-permission-title"><AgentControlIcon size={16}/>Let an agent control this tab?</span>}>
      <div class="agent-permission">
        <p>The agent in <strong>“{request.agent}”</strong> wants to read and operate this tab: clicking, typing and navigating until you stop it.</p>
        <div class="agent-permission-tab"><strong>{request.tab.title}</strong><span>{request.tab.url}</span></div>
        <Show when={request.previous}><p class="agent-permission-note">This takes control away from “{request.previous}”.</p></Show>
        <div class="dialog-actions">
          <Button variant="ghost" onClick={() => answer(false)}>Don’t allow</Button>
          <Button variant="primary" onClick={() => answer(true)}>Allow</Button>
        </div>
      </div>
    </Dialog>;
  }}</Show>;
}
