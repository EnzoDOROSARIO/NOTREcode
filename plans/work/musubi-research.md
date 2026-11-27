> Status (2026-11-27): **Decided; research**. Comparison landed (wlqnuork); no jj-musubi implementation chunk.

# jj-musubi research

## Upstream

[jj-musubi](https://github.com/bos/jj-musubi) is Rust software syncing jj repositories including unfinished snapshotted work. A daemon per machine talks SSH to a self-hosted hub. It transfers operation log, commits, bookmarks, tags, remote bookmarks and machine-prefixed workspace commit identities. Checkout files, untracked files, remote URLs and configuration remain local. Offline changes reconcile on reconnect; competing rewrites diverge and bookmark conflicts remain for resolution. It does not replicate maocode thread state. It is for one trusted person: anyone with hub access can read and write all hives. Snapshot limits can hold outgoing sync. Its driver uses a NodeCore policy, remote hub and staged operations before realization (`crates/musubi-sync/src/driver.rs`). README describes machine-checked models and failure-injection tests, not proof of production maturity. 83 stars, latest commit 2026-11-26, updated 2026-11-26; Apache-2.0, compatible subject to notices and project license review. Source: [how it works](https://github.com/bos/jj-musubi/blob/main/docs/how-it-works.md), [README](https://github.com/bos/jj-musubi), [license](https://github.com/bos/jj-musubi/blob/main/LICENSE).

## Maocode today

### Fleet
1. Content-addressed disk snapshots transfer uncommitted and untracked files to remote workers.
2. Coordinator sends a manifest and only missing blobs over worker connections.
3. Workers materialize per-run directories and delete them when finished unless debugging is enabled.
4. VCS internals, secrets and installation databases are excluded.
5. This is execution input, not bidirectional JJ history replication. Evidence: `/tmp/mao-land/plugins/fleet/README.md`, `src/coordinator.ts`, `src/worker.ts`.

### workspace-jj
1. Each thread receives a separate JJ workspace, or git worktree for git-only repos.
2. Workspace records map threads to local paths; JJ owns the actual content.
3. Snapshot describes a change and starts another; integrate rebases then advances the local base.
4. Integrate never pushes or fetches; multi-repo projects operate per member.
5. Local bookkeeping and working directory are not automatically migrated. Evidence: `/tmp/mao-land/plugins/workspace-jj/README.md`.

### Team space plan
1. Existing federation grants support per-thread live read/watch/act, subject to authorization.
2. The team-space plan proposes a signed peer roster keyed by normalized git remote URL.
3. This is a plan, not evidence that its team plugin has shipped.
4. The remote identifies a shared repository; the plan does not implement live JJ history synchronization.
5. Feed and thread streams address collaboration; optional commit trailers connect changes to threads. Evidence: `team-space.md` §§1–4.

### Portals
1. A portal represents access to a thread owner's localhost TCP port.
2. It is opt-in, expiring and revocable, with thread access checks.
3. It can expose a development server; it is not a repository sync mechanism.
4. The inspected README says carriers and gateway are later chunks, so do not assume remote forwarding shipped.
5. Evidence: `/tmp/mao-land/plugins/portals/README.md`.

## Scenarios

| Scenario | Maocode today | Musubi? | Why |
|---|---|---|---|
| Worker running turn | Fleet sends transient filtered workspace snapshot | No | Different purpose; worker does not need replicated history. |
| Teammate reviews live | Federated thread watch; repo identity/feed are planned | Maybe | Live JJ history helps code review, but trust-all hub is inappropriate for granular multi-user access and does not deliver thread UI. |
| Laptop ↔ VPS continuing same thread | Local workspace; federation enables remote interaction, not automatic thread/workspace migration | Yes, partly | Replicates JJ state but not thread DB, workspace records or checkout; handoff remains necessary. |
| Offline then sync | JJ local; no automatic cross-machine JJ sync identified | Yes | Reconciles operations when hub reachable, subject to conflicts and explicit checkout updates. |

## Verdict: watch

Watchtower: yes. Strong local-first offline design, but hub is a required coordinator for this optional tool, not suitable as a mandatory maocode server. Rust binary and jj internals do not directly fit Effect/TypeScript or all deployment targets; use only as an optional plugin/sidecar experiment, not a core dependency. Apache-2.0 is permissive; preserve notices and review compatibility. Validate security, versions and end-to-end handoff before adoption. Not needed for fleet or portals, potentially valuable for personal multi-machine VCS continuity. Research based on source and documentation, not a live sync test.
