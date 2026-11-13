---
name: rom
description: Update the current Git worktree onto latest main by rebasing or merging, preserving local work and resolving conflicts. Use for rom, rebase or merge, or requests to bring a worktree up to date with main.
---

# Rebase or merge

Bring the current worktree onto freshly fetched main while preserving its commits and local changes. The request authorizes fetching, creating local recovery refs, stashing/restoring changes, rebasing, merging when appropriate, and resolving conflicts; do not ask for separate permission to stash. Do not push or change another worktree.

## Inspect and preserve

- Inspect repository instructions, `git status --short --branch`, the current branch/HEAD, remotes, and any ongoing merge/rebase. Do not overwrite or abort an operation that predates this invocation. If one is in progress, explain the state and ask for direction.
- Default to `origin/main`; use another remote only when repository configuration or the user identifies it as authoritative. Fetch main explicitly (for example, `git fetch origin main`) and record the resulting `FETCH_HEAD` commit immediately. Use that fixed commit for integration and verification. If fetching fails, stop rather than using stale main.
- Record the starting HEAD, branch, staged/unstaged diffs and untracked-file inventory. Create a unique recovery ref such as `refs/rom/<unique-id>/head` pointing to starting HEAD before rewriting anything. In detached HEAD, preserve that state rather than inventing a task branch.
- If dirty, use `git stash push --include-untracked -m "rom <unique-id>"`. Capture the new stash object ID immediately and pin it under `refs/rom/<unique-id>/stash`; stash entries are shared across worktrees, so never rely on `stash@{0}` later. Confirm that the stash was actually created and that tracked and untracked work is safely captured before proceeding. Leave pre-existing stashes alone.
- Ignored files and dirty submodules are not captured by this stash. Preserve them separately if integration could affect them; do not use clean/reset or overwrite them to make progress. Stop with a concrete explanation if preservation cannot be assured.

## Integrate main

Prefer rebase for local task commits. Use `git rebase <fetched-main-commit>`. If meaningful merge topology must survive, consider `--rebase-merges` or a merge. Prefer merging when rewriting shared commits would be inappropriate or preserving existing topology makes the result clearer. Explain the choice briefly; a merge is already authorized.

For a merge, use `git merge --no-edit <fetched-main-commit>`. To switch after a failed rebase, first abort only the rebase started by this invocation and verify HEAD is back at the saved starting commit. A merge does not eliminate the need to understand conflicts.

Resolve straightforward conflicts by reading both sides and surrounding code, preserving the task's intent and upstream behavior. Stage only resolved paths and continue the operation. During rebase, ours/theirs differ from the intuitive task/upstream labels: inspect content instead of blindly choosing a side. Do not skip commits or accept whole sides merely to finish.

For complex conflicts, explain the affected behavior and concerns. Continue autonomously if the intended resolution is clear, recording the reasoning and relevant checks. If intent is ambiguous or preserving work is uncertain, stop with the exact unresolved paths, recovery refs, stash ID if any, and the decision needed. Keep recoverable state intact; do not claim success.

## Restore and verify

- After integration succeeds, restore the captured stash with `git stash apply --index <saved-stash-object-id>`, preserving staging where possible. Use apply rather than pop so the backup survives failures.
- If application fails, inspect status and diffs first: application may be partial. Do not blindly apply again or reset the worktree. Resolve conflicts against the saved stash's index/worktree snapshots, restore any missing untracked files, and reconstruct original staging where practical. Report any staging differences. Never commit restored user edits merely to clear conflicts.
- Confirm `git merge-base --is-ancestor <fetched-main-commit> HEAD`, no unmerged index entries or ongoing operation, and that original commits and local edits survive. Compare the saved history with the new history (for example, `git range-diff` for a rebase) and check restored staged, unstaged, and untracked content against the saved snapshots. Account for intentional conflict resolutions rather than expecting identical patches against changed upstream code.
- Run checks appropriate to the integrated changes, especially conflict resolutions. Report failures or checks that could not run. Keep the recovery refs and captured stash until preservation is verified; retaining them afterward is acceptable and should be reported. If dropping the stash entry, locate it by saved object ID and delete only that exact entry, never clear the stash stack.

Finish with the strategy used, fetched main commit, conflict decisions or concerns, verification results, local-change restoration status, and any retained recovery refs/stash. Be concise.
