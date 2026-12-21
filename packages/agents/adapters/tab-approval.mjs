// How a browser_request_tab call appears in the conversation's approval card.
// Hydra refuses the call afterwards unless these details match the real tab.
export const tabRequestTool = 'browser_request_tab';
export function tabRequestDisplay(input) {
  if (typeof input?.url !== 'string') return undefined;
  const title = typeof input.title === 'string' ? input.title : '';
  return {display: {title: 'Let the agent control this tab?', subtitle: 'Read, click, type and navigate until you stop it', label: title || input.url, approveLabel: 'Allow control'},
    preview: [title, input.url, input.takeover ? 'Takes control away from another conversation.' : ''].filter(Boolean).join('\n')};
}
