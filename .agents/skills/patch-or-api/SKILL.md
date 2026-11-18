---
name: patch-or-api
description: Decide whether a Chromium change should be a one-off patch or a reusable native API the Hydra shell can drive without future patches. Use before proposing or writing a new or changed patch in packages/browser/patches, or when asked "patch or API?".
---

# One-off patch or reusable API?

Before proposing a Chromium change, decide its shape and give the user an honest recommendation with reasons. Do not default to "build an API" because it sounds more general, or to "just patch it" because it is quicker.

## Gather facts first

- Diagnose the root cause. The shape depends on *why* upstream misbehaves, not on the symptom.
- Read `packages/browser/patches/README.md` and `series`. Look for existing patches that fix the same kind of gap, and for existing shell APIs (`hydra*` bridge functions, `overlay/`) that this could extend.
- Check whether upstream already defines a contract for the behavior, such as a Mojo interface the upstream WebUI toolbar implements but Hydra's shell ignores. Implementing that contract is often the real API.

## Ask these questions

1. **Is it a choice or a bug?** If the shell would only ever pick one value, a switch or pref is a knob with one correct setting. Fix it directly. An API pays off when the shell has real, varying decisions to make, such as shortcuts rebound at runtime (0036) or menus drawn in shell UI (0030).
2. **Will the shell iterate on it?** If the behavior will change often (UI, layout, bindings), exposing data or control to the shell avoids native rebuilds. If it is fixed native behavior, it won't.
3. **What does each option cost to carry?** Every native API still lives in a patch: the plumbing, the bridge and the shell caller all need rebasing on each Chromium update. Compare that with the size and stability of the code a one-off patch touches.
4. **Does it move a security-sensitive decision?** Permission prompts, origin display, input protection and similar decisions should stay in Chromium unless there is a strong product reason. An API that lets the shell override them is a liability.
5. **Is this the second or third patch of the same kind?** Repeated fixes for one underlying gap (for example, "Chromium assumes a toolbar Hydra doesn't have") argue for consolidating them into a shared predicate or helper. Don't build a framework on the first occurrence.
6. **Would an API create a real feature?** If exposing the behavior enables something users or agents want (custom prompts, agent-handled requests), say so. Recommend it as its own deliberately designed project, not a side effect of a bug fix.

## Recommend

- Give one recommendation and the two or three reasons that decide it. Name the alternative and when it would become worth doing.
- For a one-off patch, base its condition on the real property ("this window has no toolbar UI to host the chip"), not on "this is Hydra". Then the patch removes itself if Hydra later adopts the upstream behavior.
- For an API, sketch the smallest surface: what native exposes, what the shell calls, and where it lives (prefer `overlay/` over large patch hunks).
- Include a regression test that would fail if a Chromium update reintroduces the problem.
- Keep it short. The user wants a judgment, not a survey.
