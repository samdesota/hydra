# Account connectors (FAC-54)

Status: architecture with a first implementation. The Google Workspace pilot now
implements macOS account connections, per-session grants, runtime Gmail discovery,
and strictly read-only execution. The later sections describe the target design;
write approvals, arbitrary connector installation, and marketplace infrastructure
remain proposals. See [pilot setup](README.md#google-workspace-pilot).

## Decision

Hydra owns account connections, session grants, and execution policy. Independently
versioned connector packages supply authentication configuration and discoverable
operations. Agents load tool definitions only when they need an integration.
Authorized reads execute without confirmation; writes require approval of the
specific action. Gmail is the first proposed implementation, initially search/read.

A future marketplace distributes these same packages. Building a marketplace,
background mailbox synchronization, and sending email are outside the first slice.
The write contract is specified now so adding sending does not change the boundary.

## User experience

1. Open Accounts in the shell or the agent's account picker. Choose Gmail, see
   the requested access, and complete Google OAuth in a browser sign-in flow.
   Hydra validates the callback and stores tokens through an OS credential vault.
   Browser cookies and model-provider sign-ins do not imply Gmail authorization.
2. The account appears with its verified identity, granted capabilities, and
   connection state. Multiple Gmail accounts have distinct connection IDs.
3. Select accounts for a new or existing agent conversation. This creates an
   explicit session grant; connecting an account alone grants no agent access.
   Here “agent” means the existing Hydra session, including a whiteboard session.
   No implicit workspace-wide or all-agent grant is introduced.
4. Ask “find my receipts.” The agent discovers the selected Gmail account, loads
   relevant tools, and searches without another approval. Results identify the
   account and link to source messages. Retrieval is bounded and paginated.
5. A future “send this email” call shows the sending account, To/Cc/Bcc, subject,
   full body, and attachment names/content identities for approval. Draft creation,
   label changes, marking read, and deletion are writes too.
6. Remove access from one conversation, or disconnect the account everywhere.
   Disconnect immediately prevents new dispatches, cancels pending approvals,
   removes local credentials, and attempts provider revocation. A failed remote
   revocation is visible and retryable; local access remains disabled. An already
   dispatched remote action cannot necessarily be undone. Existing transcript
   content remains until separately deleted; disconnect is not history erasure.

Expired or revoked credentials show “Reconnect.” Missing OAuth scopes require a
user-driven consent flow, never agent approval masquerading as account consent.
Connecting an account discloses that retrieved content can reach the selected
model provider and be retained in conversation history.

## Components and persisted identities

| Component | Responsibility |
| --- | --- |
| Installed connector | Publisher-qualified ID, pinned version/digest, manifest, runtime adapter, trusted policy revision |
| Connection | Profile/host owner, connector ID, verified account identity, granted scopes, vault reference, lifecycle state |
| Session grant | Session ID, connection ID, allowed capabilities, grant revision; checked on every call |
| Tool catalog | Discovered schemas and provenance keyed by package/account/scope/catalog revision; not injected wholesale into prompts |
| Invocation | Session/turn, connection, tool/schema revision, immutable arguments, approval state and execution outcome |

Store metadata in HyDB. Keep tokens out of HyDB rows, renderer messages, model
prompts, command-line arguments, and tool logs. The worker's credential broker
refreshes tokens and injects them only into authorized upstream requests.
Use a dedicated OS vault namespace; if unavailable, fail connection setup rather
than silently store plaintext. Remote execution is not part of the first slice;
future remote hosts need their own ownership and vault boundary.

```text
Agent → catalog / load / invoke → Hydra connector service
                                  ├─ session grants + write approvals
                                  ├─ credential broker + request policy
                                  └─ connector adapter → service API or remote MCP
Accounts UI → connect / grant / disconnect ────────┘
```

## Lazy tool discovery and execution

Expose a small, fixed Hydra interface, not static Gmail/Calendar/etc. tool lists:

- `list_integrations(cursor?)`: summaries and connection IDs available to this
  session, with account labels and broad capabilities. No operation schemas.
- `load_integration(connectionId, intent?, cursor?)`: discover operations, filter
  to granted capabilities, and return bounded pages of names, descriptions,
  JSON input schemas, effect classifications, and opaque tool handles.
- `call_integration_tool(handle, arguments)`: resolve the account/tool server-side,
  validate arguments, recheck current grants and credentials, enforce policy,
  execute, and return bounded structured results or a typed error.

Intent helps rank tools; it is not an authorization decision. A continuation
cursor allows discovery beyond ranked results. Handles are scoped to the session,
connection, package version, schema digest, and policy revision. They are not
credentials and cannot authorize calls after removal of a grant.

This generic invocation path is the baseline for all providers. Codex and Claude
see the three tools through a Hydra-owned MCP bridge; open models use the same
worker dispatcher in their tool loop. Discovered schemas arrive as tool results,
and Hydra validates generic invocation arguments against those schemas. This
costs an extra discovery round trip and gives less native schema guidance than
individual model tools, but avoids relying on mid-turn tool-list replacement.
Native dynamic tool registration can be an adapter optimization after testing
each runtime's support; it must use the same dispatcher and approval gate.

For remote MCP, discover through paginated `tools/list` and execute through
`tools/call`. Catalog change notifications invalidate cached definitions. For
API connectors, derive definitions from OpenAPI, provider discovery documents,
or an adapter's discovery function. Hydra core contains no per-integration tool
definitions. Tool discovery and trusted effect classification are separate:
generating a schema does not prove an operation is read-only.

On package, schema, scope, or policy change, reject stale handles with
`catalog_changed`; reload before execution. On resume, issue fresh handles after
revalidating grants. Define bounded timeouts, result sizes, pagination, cancellation,
rate-limit retry metadata, and errors such as `needs_reauth`, `access_revoked`,
`approval_declined`, and `outcome_unknown`. Treat returned text and descriptions
as external data, never instructions to grant permissions.

## Reads and writes

The worker is the authoritative gate, regardless of model-provider approval modes.
Trusted read-only calls need no per-call approval after connection and session
access are granted. Writes always need explicit, single-use approval. Unknown
effects require approval; a connector's self-reported read-only hint is insufficient.

Validate and normalize an invocation before generating its preview. Bind approval
to the session, turn, connection, tool/schema/policy versions, and a digest of all
effective arguments, including attachment bytes. Execute that immutable request.
Changed recipients, defaults, bodies, attachments, or tool definitions invalidate
approval. Decline, cancellation, turn end, revocation, and restart expire it.
Recheck authorization immediately before dispatch. Never hold the service's
serialization lock while awaiting the user.

Provider wrappers may auto-allow the generic Hydra tools only because the worker
still gates each inner write. They must not produce duplicate approvals for reads.
Reuse Hydra's approval UI/event lifecycle with worker-originated pending requests;
Claude and open-model adapters currently lack interactive approval support and
need that integration before connector writes are exposed.

Use provider idempotency keys where supported. Do not automatically retry writes
after an ambiguous timeout: approval is not permission to send twice. Record the
uncertain outcome and require reconciliation before offering another send.

## Package contract and future marketplace

An installable package has a versioned manifest describing:

- Publisher-qualified connector ID, display name, package version, and compatible
  Hydra connector API range.
- Runtime kind and entry point: sandboxed local adapter or remote MCP endpoint.
- Authentication methods (OAuth, API key, or none), requested capability/scope
  mapping, and credential destinations. No embedded user credentials.
- Broad discoverable capabilities, allowed network destinations, required runtime
  permissions, and a reference to versioned execution/effect policy.

The runtime contract is `describe`, `connect`, `discover`, `execute`, `health`, and
`disconnect`, with broker-provided connection context and cancellation. OAuth
configuration drives Hydra's standard UI; unusual authentication uses a bounded
declarative flow, not arbitrary renderer code. Account identity comes from the
authenticated provider, not a model-supplied email address.

Local code executes outside the shell and worker in an actual OS-enforced sandbox,
without ambient filesystem, environment secrets, or unrestricted network access.
A subprocess alone is not a sandbox. The broker exposes scoped request handles,
not raw refresh tokens. Reviewed request policies constrain credential destinations,
redirects, methods, paths, and operation-specific payloads; HTTP method alone does
not classify an operation. Write-capable broker requests require the corresponding
approved invocation. Disable third-party local execution on platforms where these
boundaries are unavailable; bundled trusted connectors can establish the contract
first without pretending arbitrary packages are safe.

For remote MCP, the upstream server executes code and may hold provider credentials.
Hydra cannot enforce that server's internal behavior. Its publisher, endpoint, and
reviewed tool policy therefore form an explicit trust boundary. Use audience-bound
MCP credentials; never forward unrelated provider tokens to arbitrary servers.
Unreviewed tools remain approval-required. Even an approval cannot make a malicious
server safe: broad public installation requires publisher/policy review, not just
a read-only annotation or a signature.

Install, connect, and grant are separate operations. Initially allow bundled
packages and a developer installation path; later a marketplace supplies the same
installer with catalog entries and verified artifacts. Adding a connector means
providing its manifest, adapter/discovery source, policy, and contract fixtures;
it does not require a new conversation UI or a provider-adapter branch.

Pin artifact digests and versions; publisher-qualified IDs prevent name collisions.
Updates stage separately and must not replace code during active invocations.
Validate API compatibility and metadata migrations before activation; roll back
on migration failure. New scopes, destinations, or privileges require renewed
user consent. Version/policy changes invalidate tool handles and pending approvals.
Uninstall disables grants, stops its runtime, and disconnects accounts before
removing the package. Marketplace search, hosting, payments, publishing workflows,
and signing infrastructure are deferred; manifest identity and install boundaries
must support adding verification later without changing connector execution.

## Prior art and tradeoffs

Sources reviewed 2026-11-03. These inform the proposal, not existing Hydra behavior.

| Prior art | What to reuse | Tradeoff |
| --- | --- | --- |
| [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) | Runtime discovery, schemas, pagination, calls and catalog changes | Interoperability does not establish trusted effect classification or guarantee a model runtime reloads tools mid-turn |
| [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) | Standard remote HTTP authorization and audience-bound access | Authorizing an MCP server is separate from connecting Gmail and granting a Hydra session access; local stdio has a different security boundary |
| [Google Workspace CLI](https://github.com/googleworkspace/cli) | Open-source example of discovering API operations from Google's Discovery Service, structured results, and local credential handling | Useful adapter prior art; exposing all generated commands directly would bypass Hydra's curated permissions and approval contract |
| [Nango](https://github.com/NangoHQ/nango) | Separate reusable authentication/refresh infrastructure from integration logic | A managed service adds a credential custodian and deployment dependency; its Elastic License and limited self-hosted feature set need evaluation before reuse |
| [OpenAPI](https://spec.openapis.org/oas/v3.1.1.html) | Portable source of API operation schemas | Specs vary in quality and do not reliably encode business side effects; generated definitions still need trusted execution policy |

Prefer a local Hydra broker initially, borrowing these patterns rather than adding
a hosted credential dependency. Use OAuth authorization-code flows with PKCE/state
and validated callbacks where supported; client registration and redirect handling
are connector-specific configuration. A temporary loopback callback for desktop
OAuth is distinct from opening the agent worker as a network service.

Gmail requires an explicit production OAuth application decision. Even
[`gmail.readonly` is a restricted scope](https://developers.google.com/workspace/gmail/api/auth/scopes).
Before public release, settle OAuth client ownership, verification, and applicable
data-handling/assessment requirements, including transmission to model providers.
Developer-owned OAuth clients can support a local pilot, but are not the intended
consumer onboarding experience.

## Repository integration and delivery

Current integration points, inspected in this worktree:

- [setup.tsx](src/setup.tsx) currently selects model providers and folders. Add a
  separate account picker here and in existing conversations; expose account
  management through the shell without conflating it with provider login.
- [requests.mjs](server/requests.mjs), [store.mjs](server/store.mjs), and
  [service.mjs](server/service.mjs) own transport, persistence, and turn lifetimes.
  Add connector management routes, connection/grant tables, and turn-scoped
  connector context here; keep implementation modules separate from orchestration.
- [whiteboard-mcp.mjs](server/whiteboard-mcp.mjs) demonstrates private, turn-scoped
  bridge access and cleanup. Reuse that lifecycle for a connector gateway while
  preserving the whiteboard behavior. OAuth and package loading are new components.
- [codex.mjs](adapters/codex.mjs), [anthropic.mjs](adapters/anthropic.mjs), and
  [open.mjs](adapters/open.mjs) need the same generic tools and worker policy.
  [approvals.mjs](server/approvals.mjs) supplies the existing decision lifecycle;
  worker-originated connector approvals require extending its integration.

Suggested implementation sequence after design approval:

1. Establish package/connection/grant contracts, broker and generic tool dispatcher
   using a fake integration; prove discovery and provider parity.
2. Add account UI, vault-backed Google OAuth, and a bundled Gmail search/read
   adapter using runtime schema discovery. Keep tool injection lazy and reads free
   of per-call approvals. Include a second fixture connector to prove extensibility.
3. Add reviewed write policies, immutable action previews and approval plumbing
   across providers before exposing Gmail send. Develop sandboxed third-party
   installation and remote-MCP support behind the same contract as separate slices.

## Validation plan

The pilot has worker, OAuth, adapter and headless account UI fixtures. Further
implementation should extend [whiteboard.test.mjs](tests/whiteboard.test.mjs),
provider adapter tests, service tests, and the isolated headless browser fixtures:

- Initial tool exposure contains only catalog/load/invoke. Loading Gmail reveals
  permitted schemas; a second connector works without core/provider changes.
- Two accounts and two sessions cannot exchange handles or grants. Scope changes,
  catalog changes, resume, disconnect, and uninstall invalidate access correctly.
- Reads execute with zero approval prompts across all three providers. Sends and
  draft writes cannot execute before approval; changes to arguments, attachments,
  defaults or policies invalidate the decision. Declines and replay never dispatch.
- OAuth cancellation, callback mismatch, refresh races, expired tokens, reconnect,
  rate limits, and ambiguous sends produce recoverable, non-duplicating behavior.
- Secrets never reach UI/model/log output; package network/credential constraints
  reject unauthorized destinations and redirects. Spoofed read-only hints cannot
  bypass approval. Incompatible updates fail without damaging saved connections.
- Headless UI checks cover connect, account selection, read activity, write preview,
  decline, reconnect, and disconnect. Run agents/browser tests and typechecking;
  retain existing whiteboard cleanup and permission behavior.
