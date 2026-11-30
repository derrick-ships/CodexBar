---
module: CodexBar
date: 2026-11-30
summary: "CodexBar fork (custom/main) + hybrid PWA: folder isolation, cross-runtime contract parity, off-SSD build discipline."
read_when:
  - Merging upstream/main into the CodexBar fork
  - Adding providers or features that touch both Swift and bundled JS plugins
  - Building or testing CodexBar on the SpaceFS external volume
problem_type: process
component: tooling
symptoms:
  - "Upstream merges turned into large conflict resolutions across shared files"
  - "A clean spend/remaining split rendered as 42.00000000000001 instead of 42"
  - "Builds and tests failed on /Volumes/HDD with I/O errors, or on SMB with index-store errors"
  - "`import Testing` did not compile with a Command Line Tools-only toolchain"
root_cause: missing_guardrail
resolution_type: process_change
severity: medium
tags: [codexbar, fork, upstream-merge, plugins, quickjs, off-ssd, xcode-clt]
---

# CodexBar Fork and Hybrid PWA

Three lessons from keeping a heavily customized CodexBar fork mergeable while shipping a
companion Cloudflare Worker + mobile PWA.

## Lesson 1: Keep custom features in isolated folders

Custom work lives in self-contained directories rather than being woven through upstream files:

- `web/` — Cloudflare Worker + PWA (own `package.json`, tests, build)
- `Sources/CodexBar/WebLogin/` — in-app WKWebView sign-in
- `Sources/CodexBar/CloudSync/` — Mac → cloud PWA sync bridge
- `Sources/CodexBar/Providers/CustomEndpoint/` + `Sources/CodexBarCore/Providers/CustomEndpoint/`
- `Sources/CodexBarCore/Providers/Refuseless/`
- `Scripts/sync-upstream.sh` — fetch, merge, and verify in one step

**Why:** conflicts only appear where a commit genuinely touches a shared upstream file. The
`Localizable.strings` catalogs are the reliable exception, because every new user-facing string
lands in shared files across 22 locales.

**How to apply:** put new behavior in a new folder and touch upstream files only at narrow seams
(a descriptor registration, one `L(...)` key). For `Localizable.strings` conflicts, both sides
are almost always pure additions at the file tail — resolve by union (keep both) and let
`node Scripts/check-app-locales.mjs` prove coverage rather than hand-merging line by line.

## Lesson 2: Cross-runtime contract parity

The Swift host and the bundled QuickJS plugins are two runtimes that must agree on the same data
contract. Three failure classes recur:

- **String length units differ.** Swift `String.count` counts grapheme clusters; JS `.length`
  counts UTF-16 code units. A 2048-character cap enforced in Swift and a 2048 cap enforced in JS
  disagree for emoji and combining marks. Pick a unit explicitly (code points or UTF-16) and
  enforce the same one on both sides.
- **Non-finite numbers crash serialization.** `JSONEncoder` throws on `NaN`/`Infinity`. Guard with
  `isFinite` (Swift) / `Number.isFinite` (JS) before any value reaches the encoder or a
  `ctx.pct(...)` call.
- **Numeric IPv4 SSRF bypass.** `URL` and many parsers accept `127.1`, `0x7f000001`, and octal
  forms for loopback. An SSRF allow/deny check on the string form alone is bypassable. Normalize
  numerically, then compare the resolved address.

**Why:** percent math also drifts: deriving "remaining %" as `remaining / budget * 100` yields
`57.99999999999999` where `100 - (spend / budget * 100)` yields exactly `58`. Deriving from the
independent quantity and complementing keeps round numbers exact.

**How to apply:** when a value crosses Swift↔JS, write the contract down once (units, range,
finiteness) and test both runtimes against the same fixtures. Assert exact equality on round
numbers (42 of 100 must be exactly 42), not approximate equality, so drift surfaces in CI.

## Lesson 3: Off-SSD build and cache discipline on SpaceFS

The repository and all caches live on `/Volumes/Space` (SpaceFS), and one older external volume
(`/Volumes/HDD`) fails with hardware I/O errors.

- Point every cache at the SpaceFS volume: `npm_config_cache=$CACHE_ROOT/npm`, plus
  `SWIFTPM_CACHE_PATH` and `CLANG_MODULE_CACHE_PATH` (see `Scripts/sync-upstream.sh`).
- On SMB-backed volumes, disable the index store: `--disable-index-store`, otherwise SwiftPM
  writes index data the network filesystem cannot handle reliably.
- With Command Line Tools only (no full Xcode), `import Testing` will not compile and `swift test`
  is unavailable. Use `swiftc -parse` on changed files as a syntax gate, and rely on the CI
  macOS test gate for the real suite.

**Why:** failures here look like code errors but are filesystem and toolchain limits, which wastes
time chasing the wrong cause.

**How to apply:** treat `/Volumes/HDD` as forbidden; keep build roots and caches on SpaceFS; make
the local verification loop (`swiftc -parse`, `node --check`, plugin regenerate check, web
`vitest` + `tsc`) the pre-push gate, and leave compiled test execution to CI.
