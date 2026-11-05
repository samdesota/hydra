// These are informational notifications, never approval requests that Hydra answers.
export function autoReviewEvent(params) {
  if (typeof params.reviewId !== 'string' || !params.reviewId) throw new Error('Invalid Codex automatic review notification.');
  const status = ['inProgress', 'approved', 'denied', 'timedOut', 'aborted'].includes(params.review?.status) ? params.review.status : 'unknown';
  const labels = {inProgress: 'Reviewing', approved: 'Approved', denied: 'Denied', timedOut: 'Timed out', aborted: 'Aborted', unknown: 'Unknown outcome'};
  return {type: 'item', id: `auto-review-${params.reviewId}`, kind: 'auto-review', status,
    text: `Automatic review · ${labels[status]}`, payload: params};
}
