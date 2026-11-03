# FAC-58: transport diagnosis, 2026-11-03

This is an investigation report, not an implementation or an approved recovery architecture.

## Finding

A minimal request containing the wardrobe conversation's seven original images reproducibly receives WebSocket close code **1009 (Message Too Big)** from the remote endpoint. The same images succeed through Codex over HTTP. Re-encoding the images as JPEG without resizing also succeeds over WebSocket. These controlled results identify a byte-size rejection on the WebSocket route as the reproduced failure, rather than image count alone or exhaustion of the model's token window.

The exact enforcing server/proxy and its configured byte limit remain unknown. Do not infer a universal threshold from these samples. The original incident logs omit the close code, so the explicit 1009 evidence comes from the reproduction.

## Method

- Used Hydra's bundled Codex 0.160.1, matching the incident rollout. The shell PATH's Codex is 0.146.0 and was not used for inference tests.
- Used model `gpt-6.1-sol`, low reasoning, and a fixed instruction to reply only `OK`. Reasoning was held constant across the controlled tests; the incident used medium reasoning.
- Extracted seven data URLs read-only from the supplied rollout: 21,340,578 encoded bytes, including data-URL prefixes. No image payloads or credentials were printed in the diagnostic output.
- Used separate private test homes, no configured MCP servers, and disabled shell, apps, and multi-agent features. Original assets, board, and thread were not modified. Temporary authentication copies were removed after each subprocess.
- Selected transport through a separate custom provider with `requires_openai_auth=true`, the Responses wire protocol, and `supports_websockets=true/false`. Codex 0.160.1 rejects overriding the reserved `openai` provider, so the previously proposed built-in-provider override cannot be used as written.
- Also used a minimal Node `ws` client against the same authenticated Codex Responses endpoint, with no tools and no compression, to observe the close code that the app-server's generic retry notification hides. Its image-free control completed normally.
- Re-encoding and resizing were applied only to temporary test copies. No production image policy was selected.

## Controlled results

Times include app-server startup and thread creation where applicable; these are diagnostic observations, not latency benchmarks. MB means decimal megabytes of encoded image data.

| Input | Transport | Encoded image bytes | Result |
| --- | --- | ---: | --- |
| No images | Codex WebSocket | 0 | Completed, 4.8 s, no retries |
| First original image | Codex WebSocket | 1,229,290 | Completed, 10.8 s, no retries |
| First three original images | Codex WebSocket | 7,177,818 | Completed, 16.3 s, no retries |
| Seven original images | Codex WebSocket, automatic fallback | 21,340,578 | Repeated disconnects; logged HTTP fallback; completed at 99.9 s |
| Seven original images | Codex HTTP | 21,340,578 | Completed, 26.9 s, no retries |
| Seven images resized to max 512 px and encoded as JPEG | Codex WebSocket | 291,389 | Completed, 12.1 s, no retries |
| Seven images encoded as JPEG, dimensions unchanged | Codex WebSocket | 2,851,485 | Completed, 27.7 s, no retries |
| No images | Minimal WebSocket client | 0 | `response.completed`, 3.5 s |
| Seven original images, trial 1 | Minimal WebSocket client | 21,340,578 | Remote close 1009 at 30.8 s, no completed response |
| Seven original images, trial 2 | Minimal WebSocket client | 21,340,578 | Remote close 1009 at 31.5 s, no completed response |

Both minimal failing requests were 21,341,137 bytes including JSON. Code 1009 means the receiving endpoint rejected a message too large to process: [RFC 6455, section 7.4.1](https://www.rfc-editor.org/rfc/rfc6455.html#section-7.4.1).

## Original-conversation control

Copied the rollout through its last successful completion (20:09:13.782 UTC) into separate test homes with new thread IDs, then sent the same tools-disabled diagnostic prompt. The archived text and image history were retained. The HTTP copy completed in 85.3 seconds without retries; its logged request was 21,546,909 bytes before compression and 15,912,630 after. The WebSocket copy reproduced server closures and retries and was stopped by the diagnostic deadline at 210 seconds, before fallback; it did not complete. These are isolated resume tests, not byte-identical replays of the original request: tool availability, instructions, thread IDs, and reasoning effort differ from the original.

## Why Hydra appeared stuck

1. The image bytes remain in conversation history, so a short follow-up can still require a large request.
2. Codex treats the WebSocket closure as retryable and repeats the request before falling back to HTTP. The reproduction logged five sampling retries and HTTP fallback before completing.
3. `adapters/codex.mjs` drops `error` notifications when `willRetry` is true. `src/turn.tsx` continues displaying Working.
4. `adapters/codex-transport.mjs` starts and closes a private app-server for each turn. Hydra stores the thread identity but no transport preference. The incident logs show later processes retrying WebSockets after an earlier process had fallen back to HTTP: fallback is not effectively retained across these turns. This observation does not establish the provider's complete internal fallback lifetime.
5. The transport's 30-second timer covers RPC responses, not the subsequent notification stream. It does not bound this waiting period.

## Evidence and limits

Original incident: thread `01a1a2d9-0c9f-7913-8121-afacdb5f4ec7`, Hydra session `4bb85359-8cbc-4f73-a4c8-2b261e2a9d86`. Read-only log inspection confirmed five retries, HTTP fallback at 20:08:41 UTC, and a request of 21,571,614 bytes before zstd / 15,918,358 after. The rollout records task completion at 20:09:13.782 UTC.

Factory run `d204e325-16b5-4ea8-93b6-c81aad31a2be` retains command outputs under its inbox `checks/`. Exploratory probes report observed failures as data; their exit code alone is not a successful inference assertion. An initial sandbox-restricted network attempt was not counted as provider evidence. The reserved-provider configuration rejection was corrected before the comparison trials.

The initial diagnosis changed no production code or image assets. The subsequently authorized implementation is described below.

## Implemented recovery

Whiteboard image-view tools return cached viewing copies capped at a 2000-pixel edge and 512 KiB decoded bytes per image. They preserve aspect ratio and transparency, use JPEG for photographs, and reduce quality/dimensions as needed. These are local viewing budgets, not inferred provider limits. Original assets and archived conversation history remain unchanged. Identical image content reuses its encoded preview; repeated tool results still belong to the provider's history. Codex-native image generation results are owned by Codex and are not rewritten by this change.

Each active Codex conversation retains its initialized app-server and loaded thread across successful turns, allowing Codex to reuse its connection and internal transport state. Idle retention is bounded to 15 minutes and eight processes. Cancellation, failure, dead processes, or changed session configuration discard the process; the next explicit user turn resumes the stored thread. Hydra never replays a turn or tool action automatically. Whiteboard MCP sockets survive with the process, but tool access is disabled between turns and refreshed with the next turn's context.

Explicit WebSocket errors persist an HTTP preference in the conversation checkpoint, scoped to the effective provider and endpoint hash. Generic retries and rate limits do not set it. The current turn remains under Codex's existing retry policy; the next turn starts a fresh process using supported provider configuration with WebSockets disabled. For the reserved OpenAI provider, this uses an equivalent custom Responses provider with Codex-managed authentication. Installed Codex 0.160.1 was tested with this configuration. The preference survives app restart; the socket itself cannot. No credentials are stored in the checkpoint.

Retry notifications now produce visible reconnect commentary. Streaming inactivity deadlines and aggregate history pruning remain outside this implementation. Recovery does not guarantee that a provider will accept every image-heavy request.

Verification includes unit/integration tests for compression, cancellation, provider changes, durable checkpoints, process reuse and MCP revocation; installed-runtime multi-turn/restart checks; a packaged worker build; and an isolated headless screenshot of reconnect status. Revision evidence is in `revisions/7f806c1b-4000-4a0e-be02-6fd1aeea6ca1` in the Factory run inbox.
