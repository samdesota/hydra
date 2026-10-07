# Factory: high-level product and implementation plan

Status: task board, planning terminals, explicit implementation mode, recorded checks, independent SDK walkthroughs, and frozen diff review are implemented. Structured plan approval and merge controls remain future work.

Factory is a local application for defining development tasks, collaborating with Codex on a plan, running the approved work, and reviewing evidence before merging. It replaces the issue-board workflow with an interface we own, built around our repositories and Mac build environment.

## The task workflow

```text
To Do → Planning → Ready to Build → In Review → Done
```

Planning includes plan feedback and approval. Build runs belong to Ready to Build until ready for review; agent run progress is tracked separately from task status. Review includes verification and the independent summary, with changes returning to Ready to Build.

Failed, interrupted, canceled, and waiting-for-input runs remain visible on the task. Completing an agent turn does not by itself advance a task to approved or merged.

1. **Define a task.** Capture a title, Markdown description, repository, target branch, priority, labels, acceptance criteria, test requirements, and screenshot expectations. Start with list and board views, search, and a task detail panel.
2. **Generate and refine a plan.** “Generate plan” starts a Codex planning session with the task definition and repository context. Display its proposed approach, files or areas affected, verification plan, open questions, and conversation. Feedback continues that same session. Save each proposed plan as a version so the approved version is unambiguous.
3. **Approve and run.** Approving a plan moves the task to Ready to Build. “Run” starts a separate implementation session in a dedicated branch/worktree, using the approved task and plan versions. Show progress and allow follow-up instructions, interruption, and resume. Material scope changes return to plan review.
4. **Collect verification evidence.** Run the agreed tests and capture requested screenshots on the Mac. Record actual commands, exit codes, durations, outputs, and individual test cases when the runner provides them. Keep failed, skipped, and unrun checks visible. Missing evidence is not a passing result.
5. **Produce an independent summary.** Start a fresh, read-only Codex session after implementation and verification. Give it the task, approved plan, actual diff, relevant source, and recorded evidence. It explains what changed, how the change meets the task, deviations, and remaining gaps. It must inspect the work rather than rewrite the implementing agent's final message.
6. **Review and iterate.** Present the independent summary, raw diff, tests, and screenshots together. “Request changes” sends feedback to the implementation session. Subsequent changes produce new verification evidence and a new independent summary for the new revision. Keep previous review rounds available.
7. **Merge explicitly.** The user approves a specific revision and clicks Merge. Factory checks that the reviewed revision and target branch are still current, merges, records the result, and marks the task Done. Agents cannot mark their own work approved or merge it.

## Interface

Use a compact, Linear-like layout: project navigation on the left, a searchable task list or board in the center, and a focused task detail view. Status, priority, and the next available action should be easy to scan.

| Task section | What it shows |
| --- | --- |
| Definition | Editable brief, acceptance criteria, repository, labels, and verification requirements. |
| Plan | Current plan, version history, conversation with the planning session, and approval action. |
| Activity | Session progress, messages, questions, failures, retries, and stage transitions. |
| Review | Independent summary, approval status, and request-changes action. |
| Diff | Changed-file list and actual Git diff, including additions, deletions, and binary-file indicators. |
| Tests | Required checks, actual results, durations, commands, and expandable logs. |
| Screenshots | Captioned images grouped by scenario and run, with full-size inspection. |

Review, Diff, Tests, and Screenshots belong to one review screen, with an always-visible revision and merge readiness. Users should not have to search a conversation to find proof that a test ran. Preserve task definitions and planning conversations across reloads and service restarts.

## Architecture

**Frontend:** SolidJS and TypeScript in `packages/factory`, using HyApp's client and Solid bindings. Start as a local web application served by a Node service, accessible in Hydra or another browser. Reuse the browser's visual language; extract shared presentation components into a shared workspace only when needed by both applications.

**Application and persistence:** HyDB owns the schema, transactions, queries, and durable state. HyApp owns validated application commands and the gateway between UI and service. Use the installed HyDB Node persistence adapter for Factory's authoritative database. The browser currently uses IndexedDB snapshots because its shell lacks Node; Factory's service can use durable Node storage directly. Persist task definitions, plan versions, session references, review decisions, run records, and artifact metadata. Store large logs and images on disk under `.local/factory/`, referenced by database records. Keep Factory's data separate from the browser profile.

**Workflow service:** A local Node process owns allowed stage transitions, queues, session supervision, Git operations, and verification. HyApp commands such as create task, request plan, submit feedback, approve plan, start implementation, request changes, and merge enforce the workflow. Commit job requests durably before starting external processes; reconcile interrupted jobs on restart so retries do not start duplicate agents or repeat a merge.

**Codex integration:** Use a small adapter around the local `codex app-server` protocol. It supports conversation creation/resume, turns, streamed events, and approval requests. Retain thread and turn IDs so feedback reaches the correct session and conversations survive restarts. Surface questions and required execution approvals in Factory. Use local Codex authentication and configurable model settings, with a compatibility check against the installed CLI. These are sessions managed through Factory; integration with the Codex desktop task list is not an MVP dependency. [Official app-server documentation](https://learn.chatgpt.com/docs/app-server)

**Execution:** Local Git worktrees isolate task changes. Planning and summary sessions have read-only access to code; the implementation session can edit its task worktree. The service runs configured build/test commands and records their real outcomes. Start with one active implementation/build per repository, while allowing task editing and review to continue. The service listens on loopback and limits file/command access to configured repositories and artifact directories.

**Hydra build integration:** A Git worktree will not automatically contain the ignored Chromium checkout and build cache. Provide a repository-specific runner that stages the task's exact overlay and patches into a managed Chromium build environment, respects the pinned upstream version, and serializes access to its build outputs. Record the source revision and build configuration used for each run. Never present screenshots or tests from the existing main-branch binary as evidence for a changed native implementation. Validate this runner before enabling native browser tasks end to end.

## Core records

| Record | Purpose |
| --- | --- |
| Project/repository | Local checkout, target branch, build/test configuration, and runner requirements. |
| Task and definition version | Issue identity, editable brief, acceptance criteria, status, and the exact definition used for a run. |
| Plan version | Proposed plan, originating session/turn, and approval tied to that version. |
| Session and run | Planning, implementation, or summary role; Codex IDs, worktree, lifecycle state, and messages/events. |
| Verification run and artifact | Tested revision, environment/build identity, command results, test cases, log files, and screenshots. |
| Review round | Reviewed base/head commits, independent summary, feedback, and human decision. |
| Merge record | Approved revision, target branch, resulting commit, and completion/failure state. |

Task stages describe product progress; session/run states describe execution. A paused session should not erase the task's last approved plan or review history.

## Review and merge rules

- Freeze the task definition and plan versions supplied to an implementation run. Edits create a new version rather than silently changing what was approved.
- Bind the diff, summary, tests, screenshots, and human approval to the same code revision. New commits invalidate the current merge approval and identify stale evidence.
- Run user-defined acceptance checks as configured. Show any changes to acceptance-test files prominently; changing an assertion is not proof that the original requirement passed.
- Required tests must pass and required screenshots must be present before normal merge. Optional checks can be informational; skipped and missing checks remain explicit.
- If the target branch advances, update the candidate, rerun affected verification, regenerate the summary, and request approval of the updated revision. Conflicts return to implementation rather than being silently resolved during merge.
- MVP merge targets a local branch using an explicit merge commit. GitHub pull requests, remote pushes, and branch cleanup are separate later actions. Preserve unrelated checkout edits and retain worktrees after failures.

## Implementation sequence

| Milestone | Deliverable and acceptance |
| --- | --- |
| 1. Task board and persistence | Local UI/service, repository configuration, list/board, task editor, and HyDB/HyApp persistence. Tasks and acceptance criteria survive reload and restart; no pretend agent runs. |
| 2. Planning loop | Real Codex session, live conversation, plan versions, feedback, and approval. Reopening Factory resumes the same task/session and approved plan. |
| 3. Implementation runner | Dedicated branch/worktree, approved-plan handoff, progress, stop/resume, and failure recovery. Validate both ordinary package tasks and the serialized Hydra native-build adapter. |
| 4. Verification and independent summary | Actual test records, screenshot ingestion/gallery, and a separate read-only summary session. Evidence and summary identify the exact revision they describe. |
| 5. Review and merge | Raw diff viewer, feedback loop, revision-specific approval, merge readiness, and local merge. Stale evidence, changed targets, failures, and conflicts cannot silently pass. |

The first end-to-end acceptance scenario is: define a small UI task with an existing acceptance test, refine its plan, approve it, run it on the Mac, inspect the independent summary/diff/test results/screenshots, request one revision, then approve and merge. Also exercise restart recovery and a deliberately failing test.

## Initial scope

Start with one local user and local Mac execution, using this monorepo as the first managed project. Keep repository records general enough to add more local projects. Remote workers, multi-user collaboration, automatic task scheduling, GitHub synchronization, and advanced analytics come later. Factory owns task management; it does not depend on Linear.
