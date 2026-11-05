import type {ApprovalModeValue} from './approval-mode';
const key = 'hydra.agents.approvalMode';
export function readApprovalPreference(): ApprovalModeValue {
  try {return localStorage.getItem(key) === 'auto_review' ? 'auto_review' : 'user';} catch {return 'user';}
}
export function writeApprovalPreference(value: ApprovalModeValue): void {
  try {localStorage.setItem(key, value);} catch {}
}
