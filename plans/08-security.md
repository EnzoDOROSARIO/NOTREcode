# Security

Status: `DEFERRED` (user, 2026-11-23: "for now I wouldn't worry too much on the security stuff, I'm more interested in building the best harness possible").

Earlier user position (T:2056): trusted and sandboxed modes could both exist, delivered through plugins.

## Floor to keep from day 1

These cost almost nothing now and are expensive to retrofit:

1. Every operation call carries a participant, scope and correlation id.
2. The `admit` phase exists in every plan, so guards can be added later without new seams.
3. Secrets are referenced by name; credentials never appear in transcripts, configuration or shared resources by default.
4. **Project trust** (G9): a repository's config, hooks and plugins load only after the user trusts the directory. maocode loads project plugins by design, so this is cheap now and expensive later.
   **Implemented.** `trust.status` / `trust.grant` / `trust.revoke` (`packages/runtime/src/trust.ts`) over `<home>/trust.json`, keyed by canonical project path and a SHA-256 fingerprint of the project config, every `.maocode/` file (hooks and plugins included) and the plugin files of the directories that config declares. Grants need `confirm: true` and a `human` participant; agents are refused. `trust.default: "ask" | "trusted"`, `trust.reaskOnChange` (default true), and the `MAOCODE_TRUST_ALL=1` CI escape hatch live in the installation file only. An untrusted project makes the runtime load the installation config only, skip `.maocode/` sources, and report `runtime.info.trust` with a `mao trust` hint; `@maocode/plugin-host` gets a `sourceTrust` predicate that fails closed (an untrusted source is never read, hashed, watched or created), and `trust.grant` starts serving and watching the project source without a restart (a revoke drops it). Tests: `packages/runtime/test/trust.test.ts`, `packages/plugin-host/test/trust.test.ts`.
   **Still open:** project hooks have no loader yet (a future one must consult `trust.status`; `plugins/workspace-jj` reads `.maocode/workspace.json` directly today), project config keys other than plugin sources apply at the next boot after a grant, and another process's grant is seen at the next boot of a long-running process.
5. **Transports expose an explicit set of operations.** `invokeEncoded` can reach every registered operation, so a transport facing peers or the network names which operations it serves (the retired `poc/federation` spike, now [`plugins/federation`](../plugins/federation/README.md), found `hosting.export` reachable by a peer before this check).
6. Configuring operations is itself an operation (`operations.configure`), so who may change compositions can be restricted later.

## Later

1. Non-bypassable enforcement: the capability check mechanism lives in the kernel; policies are plugins, and only trusted scopes may install them. An untrusted plugin cannot remove its own constraints.
2. Sandbox modes per plugin and tool (worker, process, WASM, microVM).
3. Delegated capabilities (UCAN-style) and their revocation story.
4. Agent-authored compositions and plugins activated only after review or approval.
5. Codex-style trust pinned to the content hash of user-config hooks.
6. Untrusted shared compute: code and data exposure risks for owners and consumers, verification of results.
7. Redaction before sharing threads across installations.
