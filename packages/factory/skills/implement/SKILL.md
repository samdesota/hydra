---
name: implement
description: Implement a Factory task from its agreed plan in the task worktree, verify the change, and submit it to Factory for an independent walkthrough.
---

When the user selects this skill in Codex (`$implement` or the `/skills` picker) or Claude Code (`/factory:implement`), ask Factory to activate a fresh implementation run before editing. End that turn with exactly `Factory: start implementation.` as your final message. Do not run commands or reuse an old run's inbox in that turn. Factory recognizes the explicit skill invocation and this handoff, then resumes this conversation with write access, a new run context, and the completion hook. If Factory does not resume, use the Factory `/implement` button; never claim that the handoff itself implemented anything.

When Factory supplies the activation prompt with a Run ID and Run inbox, follow the accompanying user request using that context and the planning conversation; do not request another activation. Write access does not require implementing the entire task. If the user asks only to investigate or confirm access, do that without submitting completion. Only when no accompanying instructions were supplied, implement the task as planned. `/implement` is the user's authorization to move from planning to implementation; earlier planning-only instructions no longer apply. If the user asks you to create a Factory task or ticket, use the `create_task` tool from the `factory` MCP server; it only adds a To Do task to the board, so it is allowed here. Keep unrelated changes intact. Ask about missing decisions only when they materially block implementation.

The verification and completion helpers are `scripts/verify.mjs` and `scripts/complete.mjs` relative to this skill’s directory. Resolve their absolute paths from the loaded skill path.

Run the relevant checks and fix failures caused by the change. Use the supplied verification helper so Factory retains the actual command, exit code, and output:

`node <verify-helper> --inbox <run-inbox> -- <command> <arguments...>`

The helper runs in your current directory. Run it from the task worktree. If an appropriate build or test cannot run here, say why; do not claim an existing main-branch build verifies these changes.

For visual changes, capture screenshots of the updated UI running this worktree's implementation. Include the affected screens and relevant interaction states so the user can review the result. Inspect the screenshots before submitting them, save them as PNG files inside the task worktree or run inbox, and include their absolute paths in the completion report's `screenshots` array. Screenshots are required for visual changes; do not substitute images from an unchanged build or fabricate evidence. If you cannot run the updated UI or capture screenshots, report the reason and submit a `blocked` outcome rather than claiming verification is complete. Screenshots are optional for changes with no visual effect.

When the initial implementation is finished, invoke the supplied completion hook once, passing JSON on stdin:

`node <completion-helper> --run <run-id> --inbox <run-inbox>`

The JSON is `{ "outcome": "complete", "summary": "What was implemented and verified", "screenshots": ["absolute/path/to/image.png"] }`. Use `"blocked"` instead of `"complete"` when work remains and you cannot proceed. Screenshot files must be inside the task worktree or run inbox. The helper records a durable completion request; Factory snapshots the changes and launches a separate read-only walkthrough session in the background.

Finish edits and checks before invoking the hook. After submission, stop editing, send a brief final response, and end your current turn immediately. Do not poll, sleep, or continue working to stay available. Ending a turn does not close the conversation: Factory keeps the agent session open for revisions until it successfully merges and pushes. When the user requests changes, continue in this same conversation and worktree. By default, finish the edits and checks, submit fresh screenshots when possible using the evidence-only hook below, then send a final response and end the turn without regenerating the summary. Factory marks the previous summary outdated; the user clicks **Update summary** to regenerate it. Discussion or an idle turn never completes a revision.

For **each revision**, allocate a fresh UUID before running checks. Use `<run-inbox>/revisions/<revision-uuid>` as the verification helper inbox so checks belong to that revision only. When the revision is complete, capture and inspect fresh screenshots when possible. Unless the user explicitly requested summary regeneration, invoke:

`node <completion-helper> --run <run-id> --inbox <run-inbox> --revision <revision-uuid> --screenshots-only`

Pass the same completion JSON. If screenshots are unavailable or the iteration has no visual effect, send an empty `screenshots` array and explain why in `summary`. This records an immutable screenshot round without regenerating the walkthrough. Do not submit on discussion-only turns. End the turn after submission. If the user explicitly requested summary regeneration, use this command instead (including fresh screenshots in that submission):

`node <completion-helper> --run <run-id> --inbox <run-inbox> --revision <revision-uuid>`

Pass the same completion JSON on stdin. Reuse that UUID only when retrying the same submission; use a new UUID for later feedback, including after a blocked report. The helper freezes the source tree at submission time. Factory creates a new review version with the task diff against the merge base with freshly fetched `origin/main`, regenerates the walkthrough and commit message, and retains the earlier versions. After each submission, send a brief final response and end the current turn; do not exit the terminal or terminate the agent process. You do not need another `/implement` for ordinary revisions. Do not create commits, push, or merge as part of this skill unless the user separately requests it. Do not generate your own independent walkthrough or invoke the hook merely because a turn is ending.
