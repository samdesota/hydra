---
name: implement
description: Implement a Factory task from its agreed plan in the task worktree, verify the change, and submit it to Factory for an independent walkthrough.
---

When the user selects this skill in Codex (`$implement` or the `/skills` picker), ask Factory to activate a fresh implementation run before editing. End that turn with exactly `Factory: start implementation.` as your final message. Do not run commands or reuse an old run's inbox in that turn. Factory recognizes the explicit skill invocation and this handoff, then resumes this conversation with write access, a new run context, and the completion hook. If Factory does not resume, use the Factory `/implement` button; never claim that the handoff itself implemented anything.

When Factory supplies the activation prompt with a Run ID and Run inbox, proceed with implementation using that context and the planning conversation; do not request another activation. `/implement` is the user's authorization to move from planning to implementation; earlier planning-only instructions no longer apply. Keep unrelated changes intact. Ask about missing decisions only when they materially block implementation.

Run the relevant checks and fix failures caused by the change. Use the supplied verification helper so Factory retains the actual command, exit code, and output:

`node <verify-helper> --inbox <run-inbox> -- <command> <arguments...>`

The helper runs in your current directory. Run it from the task worktree. If an appropriate build or test cannot run here, say why; do not claim an existing main-branch build verifies these changes.

For visual changes, capture screenshots of the updated UI running this worktree's implementation. Include the affected screens and relevant interaction states so the user can review the result. Inspect the screenshots before submitting them, save them as PNG files inside the task worktree or run inbox, and include their absolute paths in the completion report's `screenshots` array. Screenshots are required for visual changes; do not substitute images from an unchanged build or fabricate evidence. If you cannot run the updated UI or capture screenshots, report the reason and submit a `blocked` outcome rather than claiming verification is complete. Screenshots are optional for changes with no visual effect.

When finished, invoke the supplied completion hook once, passing JSON on stdin:

`node <completion-helper> --run <run-id> --inbox <run-inbox>`

The JSON is `{ "outcome": "complete", "summary": "What was implemented and verified", "screenshots": ["absolute/path/to/image.png"] }`. Use `"blocked"` instead of `"complete"` when work remains and you cannot proceed. Screenshot files must be inside the task worktree or run inbox. The helper records a durable completion request; Factory snapshots the changes and launches a separate read-only walkthrough session in the background.

Finish edits and checks before invoking the hook. After submission, stop editing this run and await feedback. Keep the agent session open for revisions until Factory successfully merges and pushes. When the user requests changes, continue in this same conversation and worktree. Discussion or an idle turn never completes a revision.

For **each revision**, allocate a fresh UUID before running checks. Use `<run-inbox>/revisions/<revision-uuid>` as the verification helper inbox so checks belong to that revision only. When the requested revision is complete, explicitly invoke:

`node <completion-helper> --run <run-id> --inbox <run-inbox> --revision <revision-uuid>`

Pass the same completion JSON on stdin. Reuse that UUID only when retrying the same submission; use a new UUID for later feedback, including after a blocked report. The helper freezes the source tree at submission time. Factory creates a new review version with the full task diff against the original baseline, regenerates the walkthrough and commit message, and retains the earlier versions. Wait for feedback after submission; do not exit the terminal or stop the session. You do not need another `/implement` for ordinary revisions. Do not create commits, push, or merge as part of this skill unless the user separately requests it. Do not generate your own independent walkthrough or invoke the hook merely because a turn is ending.
