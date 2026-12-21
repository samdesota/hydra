import {tabRequestDisplay, tabRequestTool} from './tab-approval.mjs';
// Normalize only request types for which Hydra can collect an explicit decision.
export function codexApproval({method, params}, item, reason) {
  const details = JSON.stringify({...params, ...(item ? {item} : {})}, null, 2);
  if (method === 'mcpServer/elicitation/request' && params.mode === 'form' && params.requestedSchema?.type === 'object'
    && Object.keys(params.requestedSchema.properties || {}).length === 0 && !params.requestedSchema.required?.length) {
    const input = params._meta?.tool_params;
    const cardEdit = params.serverName === 'hydra_whiteboard' && params._meta?.codex_approval_kind === 'mcp_tool_call'
      && params.message?.includes('"update_whiteboard_card"') && typeof input?.id === 'string' && typeof input?.patch?.content === 'string'
      ? {id: input.id, content: input.patch.content} : undefined;
    const display = cardEdit ? {title: 'Update this card?', subtitle: 'Whiteboard · Card update', label: 'Update card', after: cardEdit.content.slice(0, 500) + (cardEdit.content.length > 500 ? '…' : ''), approveLabel: 'Approve edit'}
      : {title: params.message, subtitle: reason || params.serverName, label: params.message};
    const tab = params.serverName === 'hydra_integrations' && params._meta?.codex_approval_kind === 'mcp_tool_call' && params.message?.includes(`"${tabRequestTool}"`) ? tabRequestDisplay(input) : undefined;
    return {title: 'Tool approval required', details, display, ...(cardEdit ? {cardEdit} : {}), preview: JSON.stringify(params._meta?.tool_params || {}), ...tab, bulk: {approve: {decision: 'Approve'}, deny: {decision: 'Deny'}}, questions: [{id: 'decision', question: params.message,
      options: [{label: 'Approve', description: 'Allow this tool call once.'}, {label: 'Deny', description: 'Do not run this tool call.'}]}],
      response: answers => ({action: answers.decision === 'Approve' ? 'accept' : 'decline', content: answers.decision === 'Approve' ? {} : null, _meta: null})};
  }
  if (method === 'item/tool/requestUserInput') {
    const questions = params.questions;
    if (!questions?.length || questions.some(q => q.isSecret || !q.options?.length)) return null;
    return {title: 'Agent needs your decision', details, questions: questions.map(q => ({id: q.id, question: q.question, options: q.options})),
      response: answers => ({answers: Object.fromEntries(questions.map(q => [q.id, {answers: [answers[q.id]]}]))})};
  }
  if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval'].includes(method)) {
    // Never offer persistent grants or policy amendments implicitly.
    if (params.availableDecisions && !params.availableDecisions.includes('accept')) return null;
    return {title: 'Approval required', details, display: {title: method.includes('commandExecution') ? 'Run this command?' : method.includes('fileChange') ? 'Apply these file changes?' : 'Allow additional access?', subtitle: params.reason || 'Agent request', label: params.command || params.reason || 'Additional access'}, preview: params.command || JSON.stringify(item?.changes || params.permissions || params.networkApprovalContext || {}), bulk: {approve: {decision: 'Approve'}, deny: {decision: 'Deny'}}, questions: [{id: 'decision', question: params.reason || 'Allow this action?',
      options: [{label: 'Approve', description: 'Allow this request only.'}, {label: 'Deny', description: 'Do not allow this request.'}]}],
      response: answers => method === 'item/permissions/requestApproval'
        ? {permissions: answers.decision === 'Approve' ? params.permissions : {}, scope: 'turn'}
        : {decision: answers.decision === 'Approve' ? 'accept' : 'decline'}};
  }
  return null;
}
