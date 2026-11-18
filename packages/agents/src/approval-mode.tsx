import {MenuSelect} from '../../browser/ui/design-system/menu-select';
export type ApprovalModeValue = 'user' | 'auto_review';
const labels: Record<ApprovalModeValue, string> = {user: 'Ask me', auto_review: 'Automatic review'};
// A shield; automatic review adds a check so the mode reads at a glance.
function Shield(props: {value: ApprovalModeValue}) {
  return <svg class="approval-shield" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M10 3l6 2.5v4c0 3.6-2.6 6.4-6 7.5-3.4-1.1-6-3.9-6-7.5v-4z"/>{props.value === 'auto_review' ? <path d="M7.5 10l1.8 1.8 3.2-3.4"/> : null}
  </svg>;
}
export function ApprovalMode(props: {value: ApprovalModeValue; disabled?: boolean; compact?: boolean; onChange: (value: ApprovalModeValue) => void}) {
  return <MenuSelect label="Approval mode" value={props.value} disabled={props.disabled} align={props.compact ? 'start' : 'end'} iconOnly={props.compact}
    leading={props.compact ? <><Shield value={props.value}/><span class="visually-hidden">{labels[props.value]}</span></> : undefined}
    options={[{value: 'user', label: labels.user, description: 'Ask before commands and edits that need approval'}, {value: 'auto_review', label: labels.auto_review, description: 'A reviewer model approves or denies requests for you'}]}
    onChange={value => props.onChange(value as ApprovalModeValue)}/>;
}
