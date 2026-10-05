# Fast Chromium builds on macOS

Research checked October 4, 2026. Decision: build locally on the current Mac and move the same setup to a dedicated Mac mini later. Preserve incremental outputs and prioritize JS/CSS iteration without native rebuilds. Remote services below are reference options, not the active plan. Measured local results are recorded below.

## Available online artifacts

| Resource | What we can reuse | Limitation |
| --- | --- | --- |
| Official Chromium snapshots and Chrome for Testing | Finished browsers for baseline testing and experiments | They are not a published object-file cache or a linkable SDK for our modified fork. Feature availability varies by build. |
| `fetch --git-cache chromium` | A prebuilt Git snapshot and shared repository objects | Speeds checkout, not compilation. |
| Shared Siso action cache | Outputs of matching build actions | We need an accessible backend and matching inputs; we should expect to populate our own cache. |
| Our CI development app | A native Hydra build usable by JS-only developers | Native/API changes require a matching new app. |

Chromium documents its [public binary downloads](https://www.chromium.org/getting-involved/download-chromium/) and [Git snapshot checkout option](https://github.com/chromium/chromium/blob/main/docs/mac_build_instructions.md). I found no documented, generally accessible, prewarmed macOS Chromium action cache that we can depend on. Google’s contributor remote execution service requires granted access; it is not a public anonymous cache. [Contributor access](https://raw.githubusercontent.com/chromium/chromium/main/docs/linux/build_instructions.md)

## Native build strategy

**Use Siso as the primary route.** It is Chromium’s current default build system, including outside Google, and supports remote execution. Some macOS instructions still describe Ninja/Reclient, so use the pinned revision’s Siso configuration as the source of truth. [Siso status](https://chromium.googlesource.com/build/+/refs/heads/main/siso/)

**Preferred alternative to EngFlow: NativeLink.** Its free self-hosted tier includes remote execution, caching, and Linux/macOS support, and it has a Chromium/Siso integration guide. We pay for compute/storage and operate the service ourselves. The worked Chromium deployment uses Linux workers; a macOS worker/toolchain configuration still needs validation. This is a credible candidate, not a verified turnkey Hydra build service. [NativeLink pricing](https://nativelink.com/pricing), [Chromium integration](https://docs.nativelink.com/getting-started/connect-your-build/chromium)

EngFlow supports this workload but its Enterprise pricing requires a quote, so it is not the preferred cost-conscious option. [EngFlow pricing](https://www.engflow.com/product/pricing)

**Cache and execution solve different problems.** A cache avoids work already done; remote workers accelerate misses, including the first build. Siso also exposes cache-only operation and local cache options. A self-hosted or managed REAPI backend is an alternative, but macOS toolchain compatibility needs validation. Do not assume an empty cache speeds the first build. [Siso options](https://chromium.googlesource.com/build/+/99f94f29bc805fa81652e7918309f381630d1b5b/siso/subcmd/ninja/config.go)

**Linux workers are possible, with integration work.** Brave documents sending C/C++/Objective-C compilation from Macs to Linux workers using a cross toolchain. Its Rust actions on non-Linux hosts remain local in that configuration. Treat this as evidence of a viable architecture, not a turnkey setup for Hydra. [Brave configuration](https://github.com/brave/brave-core/blob/master/docs/siso_customization.md)

**ccache/sccache are fallback compiler-cache approaches.** Chromium documents ccache for Mac with Ninja; sccache supports local and remote storage. They cache compiler work rather than replacing the whole build pipeline. Prefer Siso’s integrated route; evaluate wrappers separately if remote infrastructure is unavailable rather than stacking cache systems without measurement. [Chromium ccache guide](https://chromium.googlesource.com/chromium/src/+/main/docs/ccache_mac.md), [sccache](https://github.com/mozilla/sccache)

## Proposed build profiles and cache reuse

For the fastest local arm64 development profile, start with `is_debug=false`, `is_component_build=true`, and `symbol_level=0`. Keep a separate symbol-enabled configuration for native debugging. Benchmark `use_lld=false` for native Apple-silicon local linking; upstream recommends Apple's linker there, but this is not a blanket recommendation for cross builds. [macOS build guidance](https://github.com/chromium/chromium/blob/main/docs/mac_build_instructions.md)

Use `use_remoteexec=false` for the selected local workflow. Keep `out/` and its Siso state on a fast local SSD, and validate local cache reuse with the pinned Siso version. Standardize SDK, compiler, architecture, GN arguments, and relevant paths so the setup is reproducible on the future Mac mini. Reuse is per matching action: unrelated outputs can survive a source update, while toolchain, shared-header, or flag changes can invalidate large portions. Keep release and developer configurations separate.

## Remote hosting options

Deferred in favor of local builds. Retained for future reference.

| Option | Published price | Assessment for Hydra |
| --- | --- | --- |
| Scaleway M4-XL | €0.49/hour before tax; M4 Pro, 14 CPU cores, 64 GB RAM, about 2 TB SSD | Possible future benchmark host. A 24-hour allocation costs €11.76 in base compute charges. |
| MacStadium S2.M | US$369/month; M2 Ultra, 24 CPU cores, 64 GB RAM, 2 TB SSD | Candidate for frequent builds with a persistent checkout and outputs. Performance versus the M4 Pro remains unmeasured. |
| NativeLink on rented hardware | Free self-hosted software tier plus hardware, storage, and operations | Adds a shared cache and distributed workers when one build machine is insufficient. |

Prices from [Scaleway](https://www.scaleway.com/en/pricing/apple-silicon/), [MacStadium](https://macstadium.com/pricing), and [NativeLink](https://nativelink.com/pricing). Availability and the final checkout price remain to be confirmed. Scaleway requires a 24-hour minimum and charges until the Mac is deleted, including while powered off. Export required artifacts/cache before releasing a machine. [Billing rules](https://www.scaleway.com/en/docs/billing/faq/)

A rented Mac provides hosted hardware, not a managed Chromium build pipeline. If revisited, the workflow would sync changes to one persistent checkout, run GN/autoninja there, and download the resulting development app. This moves compilation and linking off the laptop without first integrating a distributed worker system. It does not automatically make compilation faster than a comparable local Mac.

BuildBuddy is another managed execution candidate, but its public pricing page currently contains a `$X / GB` placeholder for transfer and a `$45 / core` Mac entry without a clear billing period. I did not verify a Chromium/Siso-on-macOS integration guide. Those gaps prevent a reliable all-in comparison; it is not the first recommendation. [BuildBuddy pricing](https://www.buildbuddy.io/pricing/)

If remote builds become necessary, benchmark before committing to a service. Add NativeLink only when shared cache reuse or additional workers justify its setup and maintenance.

## Highest impact for this project

Hydra now implements a development-only WebUI resource loader for its JS/CSS bundle. It serves resources through the trusted internal origin, reloads the shell, and reconnects to existing browser state. This is Hydra code, not stock Chromium hot reload. Native interface changes still require compilation. Distributing a standalone development app/tool bundle remains future work.

Measure UI edit to visible result, one adapter C++ edit to relaunch, a no-change incremental build, and a fully cold local build. Record local cache hit rates and link time. Use these measurements to tune the local setup and later size the dedicated Mac mini.

## Local findings — October 4, 2026

The initial host is an M5 Mac with 10 logical CPUs, 32 GB RAM, macOS 26.5.1, and Xcode 26.6. Hydra pins both Chromium and depot_tools in `upstream.json` and uses the local component-build configuration above.

One important issue appeared in the pinned upstream revision: Blink's binding generators are split into separate actions for remote execution, but each action also creates a pool sized to the local CPU count. Running ten such actions together produced more than 100 build processes and several minutes without a completed step. Hydra's build wrapper now prepares `third_party/blink/renderer/bindings:generate_bindings_all` with `-j 1`; each individual generator retains its internal multiprocessing. That prepass completed in 93 seconds. The subsequent C++ build keeps normal concurrency. No Chromium source patch is needed for this workaround.

Siso's `--fast_local` is explicitly enabled because redirected, noninteractive builds otherwise disable it. Keep Siso state and generated outputs between runs.

Measured on this host, without remote execution:

| Operation | Observed time | Scope |
| --- | --- | --- |
| First full browser build | 2 h 49 min 28 s | Successful 39,718-step build invocation; excludes checkout, hooks, and earlier setup/debugging. |
| Small native fix | 23–25 s plus about 10 s prepass | Actual extension/surface fixes and relinking; not a general estimate for arbitrary C++ edits. |
| No-change build | 11.9 s | 6.3 s binding prepass plus 5.6 s main build; zero build steps. |
| Hydra UI transpilation | 34 ms | Latest run; excludes Node startup. |
| Development shell reload | 253 ms | Reload through API reconnection, with a changed JS resource and surviving tabs; not time to first displayed frame. |

Chromium's UI resource target passed its TypeScript, CSS, and resource-packaging checks. Both development and packaged browser smoke suites pass. These are individual observations, not benchmark medians; see [validation](validation.md) for evidence and remaining limits.
