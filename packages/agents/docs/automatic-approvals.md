# Automatic approvals

Codex and Claude conversations offer **Ask me** and **Automatic review** at setup and between turns. New
conversations remember your last selection in this browser profile; before any
selection, they default to Ask me. Existing conversations keep their saved mode. Hydra uses Codex's native
separate reviewer through `approvalsReviewer: 'auto_review'`. It keeps
`approvalPolicy: 'on-request'`, the existing filesystem sandbox and disabled
sandbox network access. It does not approve requests itself or grant persistent
permissions. Ordinary user questions and remaining interactive approvals keep
the existing manual controls.

The supported protocol baseline is Codex 0.160.1, verified with its generated
experimental app-server JSON schema. Older/unidentified runtimes or an explicitly
disabled `guardian_approval` feature use manual review with a visible notice.
Managed restrictions remain authoritative; startup errors are surfaced rather
than retried with weaker settings. Changing mode recreates the pooled process
and resumes the conversation with the new reviewer.

## Claude

For Claude, Automatic review runs Claude Code's native `auto` permission mode
instead of `acceptEdits`. Its classifier approves or denies each tool call; when
it cannot decide, Claude asks through `canUseTool` and Hydra shows the normal
approval. Classifier denials (`permission_denied` messages) appear in the
conversation as notes. Auto mode depends on the model and account; where it is
unavailable, Claude Code's own behavior applies.

## Hydra tools

Hydra pre-approves its integration tools, so they never reach the reviewer, except:

- Tools marked `requiresApproval` (`browser_request_tab`, which asks for a tab outside
  the conversation) follow the conversation's approval mode in both modes.
- Tools that run app code (`apps_validate`, `apps_eval`, `apps_apply`, marked with
  `_meta['hydra/review']`) go to the native reviewer in automatic review mode, and
  Hydra skips its own prompt. In Ask me mode Hydra asks the user itself.

Codex runs these with `approval_mode: 'prompt'`; for Claude they are left out of
`allowedTools`. See `adapters/reviewed-tools.mjs`.

## Decisions

The native reviewer sees the exact action and retained conversation context.
Hydra retains the bundled/managed reviewer policy; it does not install a custom
policy or a command-name allowlist.

- Approve bounded low/medium-risk operations when policy allows. The screenshot's
  public store lookup is a likely candidate, but the review must include its
  redirects and local `/tmp` output, not just the word `curl`.
- Deny prohibited exfiltration, credential probing, persistent security
  weakening, and destructive actions. High-risk actions need sufficient explicit
  authorization and must satisfy policy.
- When intent/authorization is unclear, the agent should ask the user. Native
  denials return their rationale to the agent, which must choose a materially
  safer alternative or ask. Hydra does not turn denial into a one-click bypass.
  This is not a separate three-way reviewer result: the native engine owns the
  decision and subsequent clarification.

`item/autoApprovalReview/started` and `/completed` notifications are persisted
by review ID separately from actionable approval requests. The UI shows status,
rationale, risk, authorization, and exact action. Multiple reviews of one command
remain distinct. Denied/timed-out/aborted reviews never cause Hydra to send an
approval response. Unfinished reviews become aborted when the turn ends or the
worker restarts. Codex owns fail-closed execution, rejection circuit breaking,
and denial instructions. Review outcomes do not assert that an action executed.

This adds model usage and latency only where native review is triggered. Actions
already allowed inside the sandbox do not gain an extra review step. Computer
Use app approvals remain separate.

Source: [OpenAI Auto-review documentation](https://learn.chatgpt.com/docs/sandboxing/auto-review).
