import {MenuSelect} from '../../browser/ui/design-system/menu-select';
export type ApprovalModeValue = 'user' | 'auto_review';
export function ApprovalMode(props: {value: ApprovalModeValue; disabled?: boolean; onChange: (value: ApprovalModeValue) => void}) {
  return <MenuSelect label="Approval mode" value={props.value} disabled={props.disabled} align="end"
    options={[{value: 'user', label: 'Ask me'}, {value: 'auto_review', label: 'Automatic review'}]}
    onChange={value => props.onChange(value as ApprovalModeValue)}/>;
}
