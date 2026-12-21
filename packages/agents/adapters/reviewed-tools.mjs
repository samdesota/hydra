// Hydra tools are allowed without a provider prompt, except those marked with
// `_meta['hydra/review']`: a sentence saying why the call needs a decision. In
// automatic review mode they go through the provider's reviewer, and Hydra skips
// its own prompt for them (requestApproval in server/service.mjs). In "Ask me"
// mode Hydra asks instead, so the provider does not ask a second time.
export const reviewReason = tool => tool?._meta?.['hydra/review'];
// `requiresApproval` tools (from the integration registry) follow the conversation's
// approval mode in every mode.
export const providerApproves = (session, tool) => Boolean(tool?.requiresApproval) || providerReviews(session, tool);
export const providerReviews = (session, tool) => session.approvalsReviewer === 'auto_review' && Boolean(reviewReason(tool));
