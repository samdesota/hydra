# Dynamic tool runtime prototype

This is an isolated live experiment, not a production Hydra integration. It uses
Hydra's installed Codex App Server and Claude Agent SDK with existing login
credentials. Each run makes real model requests and may consume subscription
usage. There are no app installations, browser launches, or changes to provider
configuration files.

## Findings on November 12, 2026

| Runtime and mechanism | Observed result | What it establishes |
| --- | --- | --- |
| Claude Agent SDK 0.2.141, `setMcpServers` in a `PostToolUse` hook | Pass | A previously unregistered MCP server/tool can become callable within the same query and user turn. |
| Codex App Server 0.160.1, `dynamicTools` namespace with `deferLoading: true` | Pass | The agent discovers and invokes a pre-registered deferred tool using the runtime's native tool interface. This does **not** prove that a new definition can be registered mid-turn. |
| Claude, MCP `notifications/tools/list_changed` alone | No refresh observed | Loader ran, but no second `tools/list` request or successful probe invocation occurred. |
| Codex, MCP `notifications/tools/list_changed` alone | No refresh observed | Loader ran, but no second `tools/list` request or successful probe invocation occurred. |

The live Claude model was `claude-sonnet-4-6`; Codex used the configured
`gpt-6-astra`. Results describe these installed runtime/configuration combinations,
not every version of either product. We have not established arbitrary mid-turn
registration for Codex, nor unload or general permission changes. The separate
restart/resume experiment below tests new tool registration at a turn boundary.

### Claude sequence

1. Start a query exposing only the loader on the proof MCP server.
2. The model invokes `load_toolset`.
3. In the post-tool hook, the host calls `query.setMcpServers`, preserving the
   loader server and adding a separate `proof_pack` server.
4. The SDK connects the new server and fetches its tool definitions.
5. The model calls the randomly named probe as a normal MCP tool, using its schema.
6. The final answer includes the random receipt returned only by that tool.

The model never receives the new schema in the loader's text response. The new
server generates its tool name after startup, ruling out a pre-registered schema
or a hardcoded name in the user prompt.

### Codex sequence

The host supplies an eager loader plus a deferred namespace to experimental
`thread/start.dynamicTools`. The agent calls the loader, discovers the probe,
and invokes it; App Server emits `item/tool/call` for both tools. Raw events show
this installed Codex uses its native `functions.exec` / `ALL_TOOLS` / `tools.*`
interface. This is runtime tool orchestration, not a Hydra `call_app_tool` router.
The probe definition is supplied at thread startup. We do not infer when its
schema entered the model's context from the successful invocation alone.

## Run

From the repository root:

```sh
# Genuine addition of a new toolset during the same Claude turn.
node packages/agents/prototypes/dynamic-tools/run.mjs claude sdk-add

# Codex native deferred namespace, registered at thread startup.
node packages/agents/prototypes/dynamic-tools/run.mjs codex native-deferred

# Negative/compatibility probes: currently exit 1 because no refresh is observed.
node packages/agents/prototypes/dynamic-tools/run.mjs claude notification
node packages/agents/prototypes/dynamic-tools/run.mjs codex notification
```

Runs have a 120-second timeout. `PROBE_CODEX_MODEL` / `PROBE_CLAUDE_MODEL` can select
models, `HYDRA_CODEX_BIN` selects the Codex executable, and `PROBE_OUTPUT` chooses
a fresh artifact directory. Output defaults to `.logs/dynamic-tools-*` and includes
`result.json`, `mcp.jsonl` (actual discovery/calls), and `runtime.jsonl` (provider
messages). Raw logs can contain local configuration metadata and instructions;
keep them local. The compact result report is sufficient for comparing outcomes.

Claude runs with built-in tools disabled and only proof tools allowed. Codex
uses a read-only workspace, disables its shell tool and unrelated configured MCP
servers for the test thread, and forbids filesystem/network workarounds in the
prompt. It may still inherit provider-level skills or other runtime metadata;
this is not a hermetic provider configuration.

`notification` deliberately mutates the disposable server's catalog to test client
refresh behavior. Do not copy that mechanism into production discovery: session
selection should be separate from the stable authorized MCP catalog. The Claude
SDK-add case instead connects a new server with a fixed initial toolset.

## Consequence for Hydra

The shared restart/resume prototype now passes for both providers. A generic
registry can select an expanded MCP catalog, then use the same lifecycle on each
adapter: finish the loader turn, close, resume with the expanded catalog, continue.
Claude additionally supports in-place SDK attachment, but Hydra does not need that
provider-specific optimization to use a common mechanism. The production integration is verified separately by the live App Kit check below.

## Shared restart and resume prototype

```sh
node packages/agents/prototypes/dynamic-tools/restart.mjs codex
node packages/agents/prototypes/dynamic-tools/restart.mjs claude
```

Live verification passed with Codex 0.160.1 and Claude Agent SDK 0.2.141.

Both providers use the same fixed-catalog MCP server and the same host sequence:

1. Start a conversation with only `load_toolset` available.
2. Let the agent call it and finish a short internal turn with `READY`.
3. Close the provider runtime and start a fresh one with an expanded MCP catalog.
4. Resume the original conversation ID: Codex `thread/resume`, Claude SDK `resume`.
5. Automatically send a continuation asking it to finish the original task.
6. Verify it calls the new tool using a random memory token provided only in the
   original user request, then returns the tool's random receipt.

The resumed prompt contains neither the memory token nor the new tool name. The
harness checks the same conversation ID, distinct MCP process IDs, initial and
expanded tool lists, actual backend invocation, and receipt in the final answer.
Each Codex phase creates and closes its own App Server transport; each Claude
phase creates and closes its own SDK query/CLI process. Conversations are persisted
using normal provider storage so they can be resumed. Runs have a 180-second limit.

This proves a cooperative **turn-boundary handoff**, not interruption in the
middle of an unfinished tool call. The continuation is host-generated input in
the resumed conversation; it requires no second human message. Production Hydra
would need to represent the two provider turns as one ongoing user task and avoid
showing the intermediate `READY` as a final answer. It also needs cancellation,
retry, and duplicate-execution handling around the handoff.

Codex approvals must cover newly registered tools as well as the loader. An early
run discovered the new tool after resume but execution was denied because only
the loader had an approval entry. The probe now explicitly approves its harmless
new receipt tool; tool loading should never implicitly grant broader permissions.

This path changes MCP configuration when creating the new runtime. It does not
rely on `dynamicTools` being replaceable during Codex `thread/resume` or on either
runtime honoring MCP list-change notifications.

## Production App Kit flow

The shared handoff is now integrated in `server/service.mjs` and
`server/toolsets.mjs`. App Kit declares the `apps` toolset; the host exposes
`load_toolset` initially and adds the individual `apps_*` tools after resume.

The opt-in check below exercises the production service, real adapters, and real
app builder in an isolated profile. It creates, installs, and inspects an
unmodified Notebook starter and verifies that loading remained one user turn:

```sh
node packages/agents/prototypes/dynamic-tools/apps-live.mjs codex
node packages/agents/prototypes/dynamic-tools/apps-live.mjs anthropic
```

Both passed on November 12, 2026. `anthropic` is Hydra's provider ID for Claude.
These commands make live model calls and retain their isolated profiles under
`.logs/apps-live-*` for inspection.

## Native app working copies

`apps-live.mjs codex` and `apps-live.mjs anthropic` exercise the production service:
load tools → create a working copy → restart/resume with native directory access →
edit the subtitle with native tools → validate → preview → apply. The harness
asserts the source change, native-edit event, installation, and single outer turn.
It uses disposable profiles/workspaces and never launches Hydra or runs a shell
inside the app-building agent. Run only as an explicit live provider check.
