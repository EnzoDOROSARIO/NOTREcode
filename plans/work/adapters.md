> Status (2026-11-27): **In progress; proposal snapshot**. No A–D adapter refactor confirmed on main; existing Workers and SQL seams predate this plan.

# Plan: adapters — keep portable behavior independent of its installed providers

User 2026-11-27: after choosing a neutral notification contract, “Are there other interface/adapter opportunities that we missed and should do now?” Golden rule 6 is **MUST**; the rankings and proposed contracts below are **CANDIDATE**. Read-only base `main@origin` = `32ad185d`; companion plans: `notifications.md`, `share-drop.md`, `team-space.md`, `invite-collab.md`. Do not infer those proposals are in `main`.

## 1. Goal and measured evidence (`32ad185d`)

1. A useful DO profile runs the **same** portable plugins as Node, with no ambient filesystem, subprocess, Node compatibility, or accidental inclusion of the host boot catalog. Process-backed capabilities run elsewhere or explain why they are unavailable. Third-party sinks and implementations substitute without rewriting consumers or weakening authorization.
2. `rg "from '@maocode/" plugins/*/src --stats` reports 896 lines in 420 files. AST pass over 736 source modules + 80 manifests: **413 non-type cross-plugin import/re-export declarations, 257 unique directed edges**. Includes schema/operation values; excludes self, package-only and type-only imports. Graph in §8. String-dispatch architecture escapes this graph: invites alone calls members, web-app, config, runtime and participants by ID.
3. **51 plugins, 67 declarations** reach storage-sqlite; overwhelmingly `migrate`/`transaction`/`Migration`. This is real SQLite dialect coupling but *not* Node coupling: the root uses Effect `SqlClient`; Node/Bun/DO providers are separate. Do not replace it with a generic database API.
4. Real deployed entry in `deploy/src/worker-app.ts:14–21,43–65` mounts exactly `[threadsPlugin]` with six exposed operations, not `@maocode/runtime`'s profile named `worker`. `deploy/test/worker.system.test.ts:53–111` explicitly refuses `messages.send`, verifies authentication/invalid input/isolation/kernel probe/persistence across workerd restart. `deploy/test/relay.system.test.ts` proves the relay room/handshakes and a thread call, not full federation or app runtime. `poc/deploy-cloudflare` is retired (`deploy/README.md:13–14`).
5. No dependencies installed in planner checkout. `node --run audit -- … --report` failed to resolve `@effect/platform-node`; no fresh Vitest/workerd run. Existing test names below are evidence of test scope, not a fresh pass. No code changes.

## 2. Design — ranked findings and proposed contracts

Each indented shape is the proposed public boundary, not a second API for an existing operation. Keep operation IDs, tags, wire schemas, time semantics and guards unless a separate migration explicitly changes them. Use named layers for infrastructure access; use operations for domain behavior. No capabilities added to `packages/kernel`.

1. **NOW — Actual hosted composition (M pilot, L full; runs on Workers).** `packages/runtime/src/profiles.ts:282–337,404,448–496` always demands file/path, local trust and configuration, data-dir setup and defaults to platform SQLite; `worker` disables file plugin load, not the rest. `deploy/src/worker-app.ts:49` bypasses it. Adopt `SqlClient`, kernel generation and existing auth/exposure, not a fake filesystem.
   - `packages/runtime/hosted`: `hostedKernel({plugins, exposure, …kernelOptions})` needs explicitly supplied platform layers, starts only that graph.
   - DO entry supplies binding config/secrets, DO SQLite and Fetch transport; Node entry can provide the same core with Node SQLite.
   - One per-owner scoped assembly; keep deny-by-default exposure and current guards on reconfiguration; no project trust bypass, local host catalog or process service in the hosted graph.
2. **NOW — Plugin UI module delivery ≠ server plugin boot (S agent slice/M rollout; runs on Workers, potentially fewer reloads).** `agent-loop/src/plugin.ts:327–328` builds both slices; `questions.ts:120–122,443`, `turn-summary.ts:186–188,297` eagerly derive a local UI root and call `serveUiFolder`. `packages/docklayout/src/serve-ui.ts:31–50,61–68` captures FS/Path even when docklayout is absent or embedded data can answer; presence and artifacts do likewise. Slot registry is already `ui.contributions`/`contributeUi` (`docklayout/src/contracts.ts:79–94`), not a missing contract.
   - Reuse `ui.module({plugin,path}) → {source,sha256,contentType}` and `ui.contributions` in `docklayout/contracts`.
   - Optional module contribution: local checked folder, bundled content or binding-served assets; none for headless. Keep SQL/domain/CLI/question logic independent.
   - Preserve version/hash invalidation; swap contribution/asset version together, no global page reload for a single module. Do not promise fewer reloads until live swap verified.
3. **NOW — Artifact bytes vs local source acquisition (M; runs on Workers, replaceable).** `artifacts/src/plugin.ts:17–18,209–259` imports the tools resolver and web-tools URL guard, then requires FS/Path even with injected ArtifactsStore or SQLite/R2; `sources.ts:56–77` imports files inline; web card mounts at `plugin.ts:423`. `blob-store.ts:17–35` already has a byte-store port; filesystem/SQLite/R2 implementations exist.
   - Keep `ArtifactStore {kind, write, read, remove}` and content-addressing; export a pure `artifacts/blob-contract` if another adapter actually ships separately.
   - Add portable source acquisition policy: inline/text/bytes unchanged; optional `ArtifactLocalSource.read({path,maxBytes})` receives current invocation and returns typed denial/unavailable or bounded bytes.
   - Existing host containment resolver implements local source; DO uses no local source, DO SQLite or R2 and existing guarded HTTPS fetch. Put shared outbound URL policy in a neutral transport subpath only when the real call sites migrate together; deny when DNS validation cannot establish safety, retain redirect checks.
4. **NOW — Usage producer contract (S; third-party sink).** `models/src/models-plugin.ts:2,32–45`, `agent-runtimes/src/turn.ts:4,169`, `budgets/src/plugin.ts:3`, `pools/src/plugin.ts:19,1045` reach the observability root for `usageRecord`. `observability/health` already points to `health-contracts.ts` and `reportHealth` uses the kernel; tracing storage/export stays adapter-local.
   - Move existing usage input/receipt, typed error and `usageRecord` operation (same ID; `usage.record` is already Internal at `mcp/src/harness-exposures.ts:1227`) to `runtime-contracts/usage`.
   - Observability owns the default SQL sink and reports; budgets/pools keep `finalize`/other policy hooks. Third-party sink supplies the existing `impl` slot.
   - Retain current optional behavior where no recorder is loaded; internal authorized producers only, no raw prompts, credentials or response data. Keep health separate until real need.
5. **NEXT — Repository metadata, not a universal VCS rewrite (M; runs on Workers, replaceable).** Team requires spawner in setup (`team/src/plugin.ts:129–135`); `roster.ts:58–81` and `resolve.ts:58–81` run jj→git themselves. Workspace CRUD is already operations (`workspace-jj/src/contracts.ts:241–398`), local JJ and git behavior both exist, and several consumers already use that facade.
   - Internal `runtime-contracts/repository`: `repository.origin({project}) → RepoKey` and `repository.description({project,ref}) → Option<string>`; typed unavailable/failure.
   - Local workspace adapter supplies existing normalization, JJ→git behavior; remote checkout metadata adapter routes to authorized project worker, or returns unavailable. Team loads without a checkout; only repo-derived features need the adapter.
   - Preserve project/resource auth, owner-local roster writes and signatures. No filesystem paths sent to a provider that is not authorized for the project.
6. **NEXT — Installation identity and invite session boundaries (M/L; replaceable, runs on Workers).** `discovery/src/plugin.ts:1,80`, `pools/src/plugin.ts:3,348`, `task-collab/src/plugin.ts:3,90`, `portals/src/plugin.ts:4,265`, `relay/src/plugin.ts:1,105` call a federation SQL identity-loader; `team/src/plugin.ts:133–134` relies on federation service wiring. Independently `invites/src/plugin.ts:269–329,365–421,442–456,542,638–641` duplicates schemas/config knowledge to find origin, check rights and issue/revoke guest sessions. This is two seams, not one security service.
   - `runtime-contracts/installation-identity`: stable public installation id/origin and purpose-scoped sign/verify; never export private key material. SQL/WebCrypto/DO adapter loads the same installation identity; federation or external signer plugs in.
   - Access/guest session: adopt existing `members/contracts` and `web-app` operation schemas, give them leaf subpaths or neutral host contracts when needed: `threads.access/share/unshare`, `web.guestLogin/guestRevoke/guestSessions`; a supplied public origin replaces sniffing `runtime.info`.
   - Keep auth at resource owner and login transport. Missing provider is a typed refusal, never ambient owner fallback. Test no session when grant fails; revocation, reuse/expiry, cross-installation and viewer-vs-member denial. Do not reimplement grants in invites or drop.
7. **LATER (unless shipping unattended DO timers) — Durable wake port (M/L; runs on Workers).** `triggers/src/sources/time.ts:28–46,105` waits on in-instance `Effect.sleep`; `triggers/src/plugin.ts:345–353,391–397` persists cursor but forks/reconciles only while runtime lives. Cursor recovery on next boot does not wake an idle/evicted DO. Goals uses `triggerSource` through a barrel (`goals/src/source.ts:3`), not a second scheduler.
   - `runtime-contracts/wake`: `put({owner,job,revision,dueAt})`, `cancel({owner,job,revision})`, dispatch `wakeDue({owner,at})` to the owning handler.
   - Local Effect clock implementation and DO alarm implementation (minimum due for that DO, durably re-arm); source/trigger owns due, cursor, coalescing and bounded backlog.
   - Claim before effects or reuse deterministic event/run ID; alarm retry must not double-fire; stale revision ignored; do not expose alarm dispatch to clients. Lease/reconcile only where demonstrated necessary.
8. **LATER — Relay/portal attachment and connection registry (M; replaceable).** `carrier-iroh` already uses public `relay/carrier` and `RelayCarriers` (`relay/src/carrier.ts:100–113`); don't create another carrier API. Actual concrete coupling is portals dialing relay internals (`portals/src/attach.ts:2–4`), relay building federation HTTP fallback (`relay/src/plugin.ts:179–190`) and depending on `ServerConnections` through a feature barrel (`relay/src/host.ts:4,462`). Runtime already provides optional `RelayPeerApp` (`profiles.ts:470–477`).
   - Make the existing `RelayPeerApp` mounted-handler port the only federation path; move registry tag/shape to a transport leaf subpath, server-clients remains observer/persistence adapter.
   - Portal attachment leaf: `attach({validatedTarget, principal, capability, limits}) → scoped duplex`; keep relay as default, then direct or third-party carrier only via equivalent authenticated framing.
   - Separate portable WebSocket/Fetch relay from Iroh/native transport; preserve signed peer identity, capability checks, cancellation and backpressure. No forced relay latency when direct works.

## 3. Other findings / do not over-extract

| Area | Current evidence and next shape | Cost / impact / timing |
| --- | --- | --- |
| Secrets | `ai-accounts/src/{accounts.ts:2,plugin.ts:9}` imports `Secrets` via models barrel though `runtime-contracts/src/{secrets,secret-backends}.ts` already owns it. Use the canonical tag; split `HomeSecrets` (`secrets.ts:46–82`) and config-provider resolution from the portable leaf if bundle guard finds them. Env/config, file, vault already adapters; Worker binding resolver stays redacted. | S / Workers / opportunistic; no new secret interface |
| Storage and search | `storage-sqlite/src/index.ts:5–36` is dialect-specific migration/transaction utility with Node, Bun and DO layers. Threads already owns `threads.search` and FTS5/LIKE fallback (`threads/src/plugin.ts:111–112`, `search.ts:18–34`); memory has its own FTS5 (`memory/src/store.ts:106`) and operation. Preserve transaction/migration IDs; test DO capability and search parity before optimizing. If a second index ships: `upsert/remove({owner,doc})`, `search({owner,query,cursor,limit})`, canonical post-filter authorization. | S parity test, M replacement / Workers or third party / later; no generic DB/index now |
| Event bus / presence / participants | `threads/src/plugin.ts:2,86–95` and `drafts`, `members`, `inbox`, `presence`, `agent-loop` reach `events-bus` root. It already has service/transport abstraction with memory and SQLite (`events-bus/src/index.ts:1–18`); put `EventTopic`/`EventBuses`/`BusLagged`/bounded publish-subscribe in a pure leaf, keep backend selection at composition. `threads/src/plugin.ts:447–484` has message-watcher presence separate from presence plugin; don't conflate transport liveness, participant directory and durable ACLs. Only unify after identifying product consumers and expiry/lag semantics. | S leaf / Workers, replaceable; M presence / later |
| Process supervisor | `processes/src/plugin.ts:50`, `supervisor/daemon.ts:1–5,491–493` are host services. Portals consumes `processes/contracts`, not daemon. If a second supervisor is needed, reuse process operations: `start/follow/stop({process or scoped owner, …})`, durable cursor and authorized remote execution; platform spawner stays host-only. `compute-local/src/plugin.ts:4,162` directly runs `fleet.runWorker`: acceptable local adapter wiring; move to a worker-factory leaf only for a second embedding consumer. | M/L / Workers via remote execution / later |
| Model routing / runs | `advisor/src/plugin.ts:3`, `agent-loop/src/{compaction.ts:2,context-report.ts:2,turn.ts:14}`, `ai-accounts/src/{models-routing.ts:2,subscription-route.ts:2,plugin.ts:1}`, and runs-root callers in §8 mostly invoke/contribute already. Switch leaf imports to existing `models/contracts`, `agent-loop/contracts`, `runs/contracts` and `runs/authoring`; expose account lifecycle from a contract-only `agent-runtimes` subpath. `models.invoke/account/limits/recommend` and external renew/fail hooks already seams; direct HTTP provider on Workers, official CLI subscription via authorized remote host only. No provider branching in agent loop. | S import cleanup / third-party, Workers / as touched |
| OSC/desktop/clipboard | Shell, processes, local/remote external runtimes import `inbox/osc` (see §8), a pure wire parser, not notification publishing. Move scanner into a neutral terminal/transport leaf (`push(chunk) → OSC notices`, no subprocess); writers use sibling notification contract. macOS `osascript` (`inbox/src/desktop-notifications.ts:36–64`) stays optional channel. Browser clipboard already `apps/web/src/web/clipboard.ts:32–34`; invite view duplicates it (`views/invite-component.ts:166–168`); share browser helper, no server op for OS clipboard. | S / replaceable, no Worker dependency / coordinate notifications |
| Drafts / CRDT | `spaces/src/{plugin.ts:1,contracts.ts:1,apply.ts:2}` imports draft repo ops and pure `textDiff`; web uses it too (`apps/web/src/web/views/draft-sync.ts:2`). Use `drafts/contracts` and move schema limit there if needed; keep `textDiff` as pure public format helper. Existing create/get/update/remove plus watch, change IDs and cursor semantics are the adapter surface; don't promise arbitrary CRDT/format substitution without wire compatibility proof. | S / third party / as touched |
| Pure utility imports | `project-checks/src/{report.ts:1,runner.ts:3}`, `sessions/src/plugin.ts:2`, `share-links/src/page.ts:1` use `memory/redaction`; `code-intel/src/workspace-edit.ts:6` uses `tools-core/patch`; `plugin-manager/src/claude-code.ts:3` uses `skills/frontmatter`; `codemode/src/tool-mode.ts:1` uses `toolNameOf`. Versioned pure leaf contracts/helpers for shared redaction and wire names when usage warrants; avoid injectable pure algorithms. `assist/src/sessions.ts:1` only imports `DeviceCredentials` Schema from relay/client; use contract export. | S / independent bundles; not separate services / as touched |
| Inbox writers | The graph undercounts string-dispatched writes (`questions.ts:282`, among many). `inbox/src/plugin.ts:4` also uses runs root to observe operation values, not to own them. Use notifications plan's neutral publish contract and separate optional record/delivery; don't duplicate writer migrations here. | S per producer / replaceable / now in sibling plan |

## 4. Worker blocker inventory and test limits

| Layer | Blocking and conditional dependencies; coverage today |
| --- | --- |
| Kernel | No executable FS/spawner/Node references found by static scan; Web Crypto globals are present on workerd. Six kernel probe checks in deployed proof; no new kernel domain work. `packages/transport/test/no-node-imports.test.ts:6–16,52,71–120` guards syntax, not Effect environment requirements. |
| Runtime composition | `profiles.ts:295–337,404,448,503–512,751` starts local data/trust/config, defaults SQLite and optionally reaches file/language hosts and Node server. `config.ts:494`, `config-store.ts:77`, `trust.ts:219`, `runtime-plugin.ts:120`, `owner-token.ts:69`, `doctor-plugin.ts:114`, `backup.ts:29,71,163,256`, `backup-staged.ts:12`, `backup-plugin.ts:65`, `web-app-builtin.ts:44`, `secrets-catalog.ts:251–253` are host behavior/adapters to omit or replace. `lazy-dns.ts:29` imports NodeDns; `profiles.ts:176` imports federation/node, which brings Node SQLite/Crypto. Never rely on dead-code elimination of the full runtime barrel to provide this contract. `backup-archive.ts` streams in memory and is a separate portable piece. |
| Agent loop / runs | UI setup in §2.2 makes both Path/fromFileUrl and docklayout FS hard requirements. Question poll (`questions.ts:234`), run recovery and live progress are not guarantees across DO eviction. Hosted pilot needs real SQL journal + scripted/HTTP model + bounded request or durable re-entry; remote checkout revision, shell and official CLI agent runners are optional. `agent-loop/test/{questions,turn-summary,replay}.test.ts` and `workspace-revision.system.test.ts` do not prove workerd. |
| Threads and storage | `threads/src/plugin.ts:137` checks optional FS/Path only for export-path flow (check behavior without them; ordinary threads already proven); search tries FTS5 then falls back. Storage root uses `SqlClient`; `storage-sqlite/src/{node.ts:1,platform.ts,durable-object.ts:2–8}` distinguish local drivers from DO binding. `threads/test/{search,purge,migrations}.test.ts`, `storage-sqlite/test/storage.test.ts` cover feature behavior locally; port narrower DO assertions for migrations/search/rollback only when in profile. Streams/hibernation not proven by the six allowed CRUD ops. |
| Inbox/notifications | `inbox/src/plugin.ts` core uses SQL/EventBuses; optional desktop adapter requires spawner and `osascript`. Web push uses WebCrypto/HTTP (`web-push/crypto.ts:7`, `plugin.ts:163`), but enabling its UI through runtime builtins can resolve file assets (`builtins.ts:409–415`). `inbox/test/{inbox,web-push-crypto,web-push}.test.ts` and `desktop-notifications.system.test.ts` are separate, no DO center test. Don't import desktop adapter into the hosted bundle. |
| Artifacts / drop | Eager FS/Path and DNS/UI/local source issues in §2.3, even for injected store. `artifacts/test/{artifacts,r2-store,source-guards,model-attachments}.test.ts` tests real semantics separately, not the no-FS DO composition. No `plugins/drop` manifest in graph: sibling `share-drop.md` design to gate, not a shipped blocker. Drop core must use bindings/SQL and bounded payloads; Taildrop, clipboard and file export are optional host adapters, with notification and artifact contracts. |
| Team / invites | Team eager spawner and federation identity in §2.5–6; repo check should be operation-time only. Invites has no direct FS/child/Node imports (`SecureRandom.layerWebCrypto`, SQL); blockers are encoded calls to runtime/config/web app plus member/session/auth transport not provisioned in DO. `team/test/{repo-key,resolve,roster,visibility}.test.ts`, `invites/test/invites.test.ts` use Node SQLite harnesses. No Workers invite/team proof; maintain permission and one-use guarantees on each real adapter. |

## 5. Chunks — first four disjoint, lead owns lockfile/integration

| Chunk | Files (only these; new names are provisional until lead accepts plan) |
| --- | --- |
| A hosted pilot | `packages/runtime/{package.json,src/hosted.ts (new)}`, `deploy/{package.json,src/worker-app.ts,test/worker.system.test.ts,test/fixtures/hosted-worker.ts (new)}`; separate threads portability preparation. |
| B agent loop headless | `plugins/agent-loop/src/{plugin.ts,questions.ts,turn-summary.ts}`, `plugins/agent-loop/test/headless.test.ts` (new). |
| C artifact source | `plugins/artifacts/package.json` (pure `./local-source` export if needed), `plugins/artifacts/src/{plugin.ts,sources.ts,local-source.ts (new)}`, `plugins/artifacts/test/{source-guards.test.ts,headless.test.ts (new)}`. |
| D usage producer | `packages/runtime-contracts/{package.json,src/usage.ts (new)}`, `plugins/observability/{package.json,src/contracts.ts,src/usage-plugin.ts,test/usage-port.test.ts (new)}`, `plugins/{models,agent-runtimes,budgets,pools}/package.json` and only `models/src/models-plugin.ts`, `agent-runtimes/src/turn.ts`, `budgets/src/plugin.ts`, `pools/src/plugin.ts` in those plugins. Coordinate health writer work first. |

1. **A:** Add a failing bundle/composition test first: Worker takes the shared runtime subpath, boots with no `FileSystem` or process spawner, retains host-internal operation denial, and preserves restart persistence/isolation. Add a narrow pilot message append/list case only to the explicitly separate test composition (production allowlist unchanged); use current invocation/ACL semantics, not public anonymous writes. Build import allowlist/banned paths and compare against the original Worker bundle before setting any size threshold. `pnpm exec vitest run deploy/test/worker.system.test.ts deploy/test/relay.system.test.ts`.
2. **B:** Build agent loop with actual in-memory SQLite and real runs/threads/scripted model but no FS/Path/docklayout. First baseline failure should be a missing UI platform service; then run one native turn and check question/summary operation registration. Move eager UI setup behind a host/optional contribution, keep default Node web cards and CLI exposure. `pnpm exec vitest run plugins/agent-loop/test/{headless,questions,turn-summary}.test.ts`.
3. **C:** First use in-memory SQLite and no local services to put/read inline bytes: baseline missing FS. After split, no-FS inline succeeds; `path` fails with a recovery hint. With file source injected, keep real symlink containment and URL/redirect checks and run R2 parity test. `pnpm exec vitest run plugins/artifacts/test/{headless,source-guards,r2-store,model-attachments}.test.ts`. Do not broaden exposure or remote path access.
4. **D:** Test model-backed usage with only an independent recorder contribution registering the canonical contract (no observability default plugin); assert record and no channel exposure for arbitrary writes, same receipt used by budgets/pools. Initial failure can be contract path not exported; once contract exists, fail test if producers still reach root, assert missing-recorder path remains compatible. Keep a thin re-export from old observability path, no parallel operation ID. `pnpm exec vitest run plugins/observability/test/usage-port.test.ts plugins/observability/test/usage.test.ts plugins/models/test/health.test.ts`.

## 6. Do not touch / done / traps

1. No kernel domains, no file/process polyfills in DO, no silent auth/exposure changes, no config/lockfile/manifest regeneration by multiple executors; lead handles shared lockfile once. Keep edits outside `.tmp/plans/notifications.md` and drop/team/invites until their parallel work is coordinated. If a newly discovered shared file is needed, return it to lead instead of making overlapping chunks.
2. Lead: focused failing-first test evidence, build Worker and inspect inputs for local filesystem, Node drivers, subprocess/host paths and provider SDK bloat; run targeted system proofs, then `pnpm run typecheck`, `pnpm run lint`, `pnpm run fmt:check` and repo tests once for the integrated batch. Capture raw/gzip bundle comparison; no arbitrary budget bump. Edge/Alchemy proof remains separate from local workerd.
3. SQL drivers share an interface, not every SQLite build feature; respect transaction/migration ordering and ACLs. HttpRouter Fetch wiring in `deploy/README.md:237–241` avoids the earlier unresolved `HttpEffect` path. `node:`-free bundles can still die from missing `FileSystem`, `Path`, scheduler activation or SQL features. File URL values are not asset paths in workerd. Test absence instead of using permissive shims.
4. Open: choose first production DO surface after pilot (proposed progression: threads + messages → scripted native turn/usage → artifacts and notification sink → invite/membership; do not commit to exposing every plugin). Decide whether hosted profile needs unattended scheduling; if yes, promote §2.7 before triggers ship there. Follow-up accepted gaps belong in versioned deployment/verification plans; this is a proposal, not a status update.

## 7. Implementation-backed import ledger

Root references carrying only operation/schema values (B's implementation is still selected by kernel): `advisor/src/contracts.ts:2`, `agent-loop/src/{compaction,context-report}.ts:2`, `turn.ts:14`; `agent-runtimes/src/plugin.ts:1`; `ai-accounts/src/plugin.ts:1`, `subscription-route.ts:2`; `backlog/src/service.ts:4`, `budgets/src/{engine,plugin}.ts:4`, `checkpoints/src/plugin.ts:3`, `delegation/src/plugin.ts:3`, `federation/src/remote-thread-routes.ts:3`, `goals/src/{plugin,source}.ts:3,2`, `inbox/src/plugin.ts:4`, `reviews/src/reviews-plugin.ts:3`, `triggers/src/{pipeline,sources/kernel}.ts:2`, `spaces/src/{contracts,plugin}.ts:1` (limit is a shared semantic constant). Retarget leaf exports, not another interface. `agent-runtimes/src/{plugin.ts:14,turn.ts:6}`, `compute/src/plugin.ts:5`, `federation/src/sharing.ts:15` mix run authoring helpers and ops; use already public `runs/authoring` and `runs/contracts`. `checkpoints/src/{plugin,rewind}.ts:1` only uses run-kind vocabulary; no new service. `goals/src/source.ts:3` mixes trigger source contract and authoring factory; use the existing plugin authoring boundary or a leaf.

Actual import-through behavior/stable helpers are flagged above. Remaining intentional adapters: `federation/src/node.ts:2–4` embeds threads + Node SQLite for host composition, not a domain caller; `processes/src/supervisor/daemon.ts:4–5` is explicitly Node-side. `compute-{local,docker,hetzner,microvm,ssh}/src/plugin.ts:1–4`, `compute-hetzner/src/cloud-init.ts:1`, `compute-microvm/src/{image.ts:1,scripts.ts:2}` use existing public registration/`Shell`/`Ssh` ports; `compute-boatdev/src/plugin.ts:1` uses the same registration. `external-hooks/src/block.ts:1` uses the composition block-authoring facade, not an implementation. Keep these unless extraction is needed to ship a second adapter. Cross references for high fan-out implementations: event bus `agent-loop/src/{contracts.ts:1,plugin.ts:5}`, `drafts/src/plugin.ts:1`, `inbox/src/plugin.ts:6`, `members/src/{plugin.ts:2,access.ts:16}`, `presence/src/plugin.ts:3`, `threads/src/plugin.ts:2`; OSC `agent-runtimes/src/{process.ts:3,remote-process.ts:2}`, `processes/src/{processes.ts:19,attention.ts:3}`, `tools-core/src/shell.ts:3`. The SQL root conventions and risks are in §1 and §3.

## 8. Plugin runtime import graph

Scan: `rg "from '@maocode/" plugins/*/src`, then TypeScript AST static imports/re-exports and literal dynamic imports versus manifest runtime dependency sets. Codes: `c` contract/authoring facade (includes schemas and existing extension points), `r` package root, `s` other subpath. **`r/s` means inspect, not proof of an implementation call.** Runtime contracts and non-plugin packages are not graph targets. Tests/UI assets outside `src` excluded; operation-ID dispatch noted separately. No undeclared runtime dependency found; brackets show manifest dependencies unseen in `src` at runtime (possibly tests/types, not removal authorization).

```text
acp                 agent-loop:c runs:c threads:c
activity            —
advisor             mcp:c models:r threads:c
agent-loop          events-bus:r instructions:c mcp:c memory:c models:cr observability:c runs:c storage-sqlite:r threads:c tools-core:c
agent-mail          agent-loop:c federation:c inbox:c mcp:c runs:c storage-sqlite:r threads:c
agent-plan          mcp:c storage-sqlite:r
agent-presets       agent-loop:c mcp:c
agent-runtimes      agent-loop:r inbox:cs observability:cr runs:r threads:c tools-core:c
ai-accounts         agent-runtimes:r models:r storage-sqlite:r
artifacts           leftovers:c mcp:c models:c runs:c storage-sqlite:r threads:c tools-core:s web-tools:s
assist              mcp:c relay:s
backlog             agent-loop:c mcp:c observability:c reviews:c runs:r storage-sqlite:r threads:c workspace-jj:c
budgets             inbox:c mcp:c models:c observability:r runs:r storage-sqlite:r threads:c
carrier-iroh        relay:c [federation]
checkpoints         agent-loop:r runs:cr storage-sqlite:r threads:c tools-core:c workspace-jj:c
code-intel          tools-core:cs
codemode            agent-loop:cr models:c storage-sqlite:r [tools-core]
compositions        mcp:c storage-sqlite:r
compute             fleet:c mcp:c observability:c runs:r storage-sqlite:r
compute-boatdev     compute:c
compute-docker      compute:cs
compute-hetzner     compute:cs
compute-local       compute:cs fleet:r
compute-microvm     compute:cs mcp:c observability:c [fleet]
compute-ssh         compute:cs
config              mcp:c
delegation          mcp:c runs:r storage-sqlite:r threads:c triggers:c
discovery           federation:cr mcp:c storage-sqlite:r
drafts              events-bus:r mcp:c storage-sqlite:r
dsh-compat          mcp:c
events-bus          storage-sqlite:r
external-hooks      agent-loop:c compositions:c mcp:c storage-sqlite:r
federation          agent-loop:c mcp:c runs:r storage-sqlite:rs threads:cr
fleet               mcp:c runs:c tools-core:c
goals               mcp:c runs:r storage-sqlite:r threads:c triggers:cr
handoff             mcp:c models:c runs:c storage-sqlite:r threads:c
inbox               events-bus:r observability:c runs:r storage-sqlite:r threads:c
instructions        —
integration-queue   inbox:c mcp:c project-checks:c runs:c storage-sqlite:r threads:c workspace-jj:c
invites             mcp:c storage-sqlite:r
leftovers           —
mcp                 storage-sqlite:r
members             events-bus:r mcp:c runs:c storage-sqlite:r threads:c
memory              storage-sqlite:r
models              observability:cr
observability       activity:c storage-sqlite:r
pairing             mcp:c
participants        federation:c mcp:c storage-sqlite:r
plugin-manager      mcp:c prompt-stash:c skills:cs triggers:c
policies            mcp:c storage-sqlite:r
pools               ai-accounts:c federation:cr mcp:c models:c observability:r storage-sqlite:r
portals             federation:r mcp:c members:c processes:c relay:cs storage-sqlite:r
pr-steward          mcp:c storage-sqlite:r threads:c triggers:c
presence            events-bus:r mcp:c storage-sqlite:r
processes           inbox:cs leftovers:c storage-sqlite:rs threads:c tools-core:c
project-checks      agent-loop:c mcp:c memory:s storage-sqlite:r threads:c
prompt-stash        storage-sqlite:r
references          instructions:c mcp:c storage-sqlite:r
relay               federation:rs mcp:c pairing:c server-clients:r storage-sqlite:r
reviews             mcp:c runs:r storage-sqlite:r threads:c tools-core:c workspace-jj:c
runs                activity:c leftovers:c storage-sqlite:r threads:c
secret-stores       mcp:c
secret-vaults       —
self-improve        mcp:c models:c runs:c storage-sqlite:r threads:c tools-core:c
server-clients      activity:c mcp:c storage-sqlite:r
sessions            memory:s storage-sqlite:r threads:c
share-links         mcp:c memory:s storage-sqlite:r threads:c
skills              mcp:c
spaces              drafts:crs mcp:c storage-sqlite:r
storage-sqlite      —
task-collab         agent-loop:c backlog:c federation:r mcp:c storage-sqlite:r threads:c
team                federation:cr mcp:c storage-sqlite:r threads:c workspace-jj:c
threads             events-bus:r storage-sqlite:r
tools-core          inbox:cs
triggers            activity:c mcp:c runs:r storage-sqlite:r threads:c
watchtower          models:c runs:c storage-sqlite:r
web-app             mcp:c storage-sqlite:r
web-tools           mcp:c
webmcp              mcp:c
workspace-jj        leftovers:c storage-sqlite:r threads:c tools-core:c
```

## Lead decisions

1. User decision: notification operation contract neutral, notification center one adapter. User must: portable/lightweight on Workers/Durable Objects. Four chunks above proposed, not implemented.
2. Historical context: `t:c5eaecb1` informed locating the old deploy proof; current `deploy` source/test supersedes the PoC. `t:d3d4d6e7#12379` corroborates the notification decision stated in the request.
3. **DECIDED — Local hosted proof only.** `deploy/test/fixtures/hosted-worker.ts` uses `makeWorkerApp` with an explicit add-on allowlist. Keep the production Worker allowlist unchanged. Run only in local workerd; no deployment or cloud resources.
4. **Hosted HTTP limit.** Effect's Fetch router retains its abstract `FileSystem` tag and multipart-to-disk code. The Worker provides no filesystem or process service and mounts no multipart route. Operation calls take JSON; the transport's invalid-body error tells callers to send JSON, not multipart. No hosted attachment upload or disk persistence is implied by choosing the Fetch router.
5. **Chunk A local evidence.** Workerd proves bearer-authenticated threads, messages, and prompt-stash operations on DO SQLite, including restart persistence and installation separation. It also checks the emitted graph for host adapters; the handler type requires no service context. With Rolldown minified on macOS arm64, the original production entry was 561,392 bytes (181,337 gzip); after the split it is 559,324 (180,304 gzip). The separate fixture is 531,054 (169,885 gzip); unlike production it omits the relay entry. No live edge rollout.

| Item | Status | Before proceeding |
| --- | --- | --- |
| Widen the production Worker allowlist beyond threads | CANDIDATE | Choose the first operation set, review its authorization and recovery hints, and separately authorize and verify any live edge rollout. |
||||||| kymuwvlw 866a635b "fix(presence): distinguish lease renewals from joins" (parents of rebased revision)
> Status (2026-11-27): **In progress; proposal snapshot**. No A–D adapter refactor confirmed on main; existing Workers and SQL seams predate this plan.

# Plan: adapters — keep portable behavior independent of its installed providers

User 2026-11-27: after choosing a neutral notification contract, “Are there other interface/adapter opportunities that we missed and should do now?” Golden rule 6 is **MUST**; the rankings and proposed contracts below are **CANDIDATE**. Read-only base `main@origin` = `32ad185d`; companion plans: `notifications.md`, `share-drop.md`, `team-space.md`, `invite-collab.md`. Do not infer those proposals are in `main`.

## 1. Goal and measured evidence (`32ad185d`)

1. A useful DO profile runs the **same** portable plugins as Node, with no ambient filesystem, subprocess, Node compatibility, or accidental inclusion of the host boot catalog. Process-backed capabilities run elsewhere or explain why they are unavailable. Third-party sinks and implementations substitute without rewriting consumers or weakening authorization.
2. `rg "from '@maocode/" plugins/*/src --stats` reports 896 lines in 420 files. AST pass over 736 source modules + 80 manifests: **413 non-type cross-plugin import/re-export declarations, 257 unique directed edges**. Includes schema/operation values; excludes self, package-only and type-only imports. Graph in §8. String-dispatch architecture escapes this graph: invites alone calls members, web-app, config, runtime and participants by ID.
3. **51 plugins, 67 declarations** reach storage-sqlite; overwhelmingly `migrate`/`transaction`/`Migration`. This is real SQLite dialect coupling but *not* Node coupling: the root uses Effect `SqlClient`; Node/Bun/DO providers are separate. Do not replace it with a generic database API.
4. Real deployed entry in `deploy/src/worker-app.ts:14–21,43–65` mounts exactly `[threadsPlugin]` with six exposed operations, not `@maocode/runtime`'s profile named `worker`. `deploy/test/worker.system.test.ts:53–111` explicitly refuses `messages.send`, verifies authentication/invalid input/isolation/kernel probe/persistence across workerd restart. `deploy/test/relay.system.test.ts` proves the relay room/handshakes and a thread call, not full federation or app runtime. `poc/deploy-cloudflare` is retired (`deploy/README.md:13–14`).
5. No dependencies installed in planner checkout. `node --run audit -- … --report` failed to resolve `@effect/platform-node`; no fresh Vitest/workerd run. Existing test names below are evidence of test scope, not a fresh pass. No code changes.

## 2. Design — ranked findings and proposed contracts

Each indented shape is the proposed public boundary, not a second API for an existing operation. Keep operation IDs, tags, wire schemas, time semantics and guards unless a separate migration explicitly changes them. Use named layers for infrastructure access; use operations for domain behavior. No capabilities added to `packages/kernel`.

1. **NOW — Actual hosted composition (M pilot, L full; runs on Workers).** `packages/runtime/src/profiles.ts:282–337,404,448–496` always demands file/path, local trust and configuration, data-dir setup and defaults to platform SQLite; `worker` disables file plugin load, not the rest. `deploy/src/worker-app.ts:49` bypasses it. Adopt `SqlClient`, kernel generation and existing auth/exposure, not a fake filesystem.
   - `packages/runtime/hosted`: `hostedKernel({plugins, exposure, …kernelOptions})` needs explicitly supplied platform layers, starts only that graph.
   - DO entry supplies binding config/secrets, DO SQLite and Fetch transport; Node entry can provide the same core with Node SQLite.
   - One per-owner scoped assembly; keep deny-by-default exposure and current guards on reconfiguration; no project trust bypass, local host catalog or process service in the hosted graph.
2. **NOW — Plugin UI module delivery ≠ server plugin boot (S agent slice/M rollout; runs on Workers, potentially fewer reloads).** `agent-loop/src/plugin.ts:327–328` builds both slices; `questions.ts:120–122,443`, `turn-summary.ts:186–188,297` eagerly derive a local UI root and call `serveUiFolder`. `packages/docklayout/src/serve-ui.ts:31–50,61–68` captures FS/Path even when docklayout is absent or embedded data can answer; presence and artifacts do likewise. Slot registry is already `ui.contributions`/`contributeUi` (`docklayout/src/contracts.ts:79–94`), not a missing contract.
   - Reuse `ui.module({plugin,path}) → {source,sha256,contentType}` and `ui.contributions` in `docklayout/contracts`.
   - Optional module contribution: local checked folder, bundled content or binding-served assets; none for headless. Keep SQL/domain/CLI/question logic independent.
   - Preserve version/hash invalidation; swap contribution/asset version together, no global page reload for a single module. Do not promise fewer reloads until live swap verified.
3. **NOW — Artifact bytes vs local source acquisition (M; runs on Workers, replaceable).** `artifacts/src/plugin.ts:17–18,209–259` imports the tools resolver and web-tools URL guard, then requires FS/Path even with injected ArtifactsStore or SQLite/R2; `sources.ts:56–77` imports files inline; web card mounts at `plugin.ts:423`. `blob-store.ts:17–35` already has a byte-store port; filesystem/SQLite/R2 implementations exist.
   - Keep `ArtifactStore {kind, write, read, remove}` and content-addressing; export a pure `artifacts/blob-contract` if another adapter actually ships separately.
   - Add portable source acquisition policy: inline/text/bytes unchanged; optional `ArtifactLocalSource.read({path,maxBytes})` receives current invocation and returns typed denial/unavailable or bounded bytes.
   - Existing host containment resolver implements local source; DO uses no local source, DO SQLite or R2 and existing guarded HTTPS fetch. Put shared outbound URL policy in a neutral transport subpath only when the real call sites migrate together; deny when DNS validation cannot establish safety, retain redirect checks.
4. **NOW — Usage producer contract (S; third-party sink).** `models/src/models-plugin.ts:2,32–45`, `agent-runtimes/src/turn.ts:4,169`, `budgets/src/plugin.ts:3`, `pools/src/plugin.ts:19,1045` reach the observability root for `usageRecord`. `observability/health` already points to `health-contracts.ts` and `reportHealth` uses the kernel; tracing storage/export stays adapter-local.
   - Move existing usage input/receipt, typed error and `usageRecord` operation (same ID; `usage.record` is already Internal at `mcp/src/harness-exposures.ts:1227`) to `runtime-contracts/usage`.
   - Observability owns the default SQL sink and reports; budgets/pools keep `finalize`/other policy hooks. Third-party sink supplies the existing `impl` slot.
   - Retain current optional behavior where no recorder is loaded; internal authorized producers only, no raw prompts, credentials or response data. Keep health separate until real need.
5. **NEXT — Repository metadata, not a universal VCS rewrite (M; runs on Workers, replaceable).** Team requires spawner in setup (`team/src/plugin.ts:129–135`); `roster.ts:58–81` and `resolve.ts:58–81` run jj→git themselves. Workspace CRUD is already operations (`workspace-jj/src/contracts.ts:241–398`), local JJ and git behavior both exist, and several consumers already use that facade.
   - Internal `runtime-contracts/repository`: `repository.origin({project}) → RepoKey` and `repository.description({project,ref}) → Option<string>`; typed unavailable/failure.
   - Local workspace adapter supplies existing normalization, JJ→git behavior; remote checkout metadata adapter routes to authorized project worker, or returns unavailable. Team loads without a checkout; only repo-derived features need the adapter.
   - Preserve project/resource auth, owner-local roster writes and signatures. No filesystem paths sent to a provider that is not authorized for the project.
6. **NEXT — Installation identity and invite session boundaries (M/L; replaceable, runs on Workers).** `discovery/src/plugin.ts:1,80`, `pools/src/plugin.ts:3,348`, `task-collab/src/plugin.ts:3,90`, `portals/src/plugin.ts:4,265`, `relay/src/plugin.ts:1,105` call a federation SQL identity-loader; `team/src/plugin.ts:133–134` relies on federation service wiring. Independently `invites/src/plugin.ts:269–329,365–421,442–456,542,638–641` duplicates schemas/config knowledge to find origin, check rights and issue/revoke guest sessions. This is two seams, not one security service.
   - `runtime-contracts/installation-identity`: stable public installation id/origin and purpose-scoped sign/verify; never export private key material. SQL/WebCrypto/DO adapter loads the same installation identity; federation or external signer plugs in.
   - Access/guest session: adopt existing `members/contracts` and `web-app` operation schemas, give them leaf subpaths or neutral host contracts when needed: `threads.access/share/unshare`, `web.guestLogin/guestRevoke/guestSessions`; a supplied public origin replaces sniffing `runtime.info`.
   - Keep auth at resource owner and login transport. Missing provider is a typed refusal, never ambient owner fallback. Test no session when grant fails; revocation, reuse/expiry, cross-installation and viewer-vs-member denial. Do not reimplement grants in invites or drop.
7. **LATER (unless shipping unattended DO timers) — Durable wake port (M/L; runs on Workers).** `triggers/src/sources/time.ts:28–46,105` waits on in-instance `Effect.sleep`; `triggers/src/plugin.ts:345–353,391–397` persists cursor but forks/reconciles only while runtime lives. Cursor recovery on next boot does not wake an idle/evicted DO. Goals uses `triggerSource` through a barrel (`goals/src/source.ts:3`), not a second scheduler.
   - `runtime-contracts/wake`: `put({owner,job,revision,dueAt})`, `cancel({owner,job,revision})`, dispatch `wakeDue({owner,at})` to the owning handler.
   - Local Effect clock implementation and DO alarm implementation (minimum due for that DO, durably re-arm); source/trigger owns due, cursor, coalescing and bounded backlog.
   - Claim before effects or reuse deterministic event/run ID; alarm retry must not double-fire; stale revision ignored; do not expose alarm dispatch to clients. Lease/reconcile only where demonstrated necessary.
8. **LATER — Relay/portal attachment and connection registry (M; replaceable).** `carrier-iroh` already uses public `relay/carrier` and `RelayCarriers` (`relay/src/carrier.ts:100–113`); don't create another carrier API. Actual concrete coupling is portals dialing relay internals (`portals/src/attach.ts:2–4`), relay building federation HTTP fallback (`relay/src/plugin.ts:179–190`) and depending on `ServerConnections` through a feature barrel (`relay/src/host.ts:4,462`). Runtime already provides optional `RelayPeerApp` (`profiles.ts:470–477`).
   - Make the existing `RelayPeerApp` mounted-handler port the only federation path; move registry tag/shape to a transport leaf subpath, server-clients remains observer/persistence adapter.
   - Portal attachment leaf: `attach({validatedTarget, principal, capability, limits}) → scoped duplex`; keep relay as default, then direct or third-party carrier only via equivalent authenticated framing.
   - Separate portable WebSocket/Fetch relay from Iroh/native transport; preserve signed peer identity, capability checks, cancellation and backpressure. No forced relay latency when direct works.

## 3. Other findings / do not over-extract

| Area | Current evidence and next shape | Cost / impact / timing |
| --- | --- | --- |
| Secrets | `ai-accounts/src/{accounts.ts:2,plugin.ts:9}` imports `Secrets` via models barrel though `runtime-contracts/src/{secrets,secret-backends}.ts` already owns it. Use the canonical tag; split `HomeSecrets` (`secrets.ts:46–82`) and config-provider resolution from the portable leaf if bundle guard finds them. Env/config, file, vault already adapters; Worker binding resolver stays redacted. | S / Workers / opportunistic; no new secret interface |
| Storage and search | `storage-sqlite/src/index.ts:5–36` is dialect-specific migration/transaction utility with Node, Bun and DO layers. Threads already owns `threads.search` and FTS5/LIKE fallback (`threads/src/plugin.ts:111–112`, `search.ts:18–34`); memory has its own FTS5 (`memory/src/store.ts:106`) and operation. Preserve transaction/migration IDs; test DO capability and search parity before optimizing. If a second index ships: `upsert/remove({owner,doc})`, `search({owner,query,cursor,limit})`, canonical post-filter authorization. | S parity test, M replacement / Workers or third party / later; no generic DB/index now |
| Event bus / presence / participants | `threads/src/plugin.ts:2,86–95` and `drafts`, `members`, `inbox`, `presence`, `agent-loop` reach `events-bus` root. It already has service/transport abstraction with memory and SQLite (`events-bus/src/index.ts:1–18`); put `EventTopic`/`EventBuses`/`BusLagged`/bounded publish-subscribe in a pure leaf, keep backend selection at composition. `threads/src/plugin.ts:447–484` has message-watcher presence separate from presence plugin; don't conflate transport liveness, participant directory and durable ACLs. Only unify after identifying product consumers and expiry/lag semantics. | S leaf / Workers, replaceable; M presence / later |
| Process supervisor | `processes/src/plugin.ts:50`, `supervisor/daemon.ts:1–5,491–493` are host services. Portals consumes `processes/contracts`, not daemon. If a second supervisor is needed, reuse process operations: `start/follow/stop({process or scoped owner, …})`, durable cursor and authorized remote execution; platform spawner stays host-only. `compute-local/src/plugin.ts:4,162` directly runs `fleet.runWorker`: acceptable local adapter wiring; move to a worker-factory leaf only for a second embedding consumer. | M/L / Workers via remote execution / later |
| Model routing / runs | `advisor/src/plugin.ts:3`, `agent-loop/src/{compaction.ts:2,context-report.ts:2,turn.ts:14}`, `ai-accounts/src/{models-routing.ts:2,subscription-route.ts:2,plugin.ts:1}`, and runs-root callers in §8 mostly invoke/contribute already. Switch leaf imports to existing `models/contracts`, `agent-loop/contracts`, `runs/contracts` and `runs/authoring`; expose account lifecycle from a contract-only `agent-runtimes` subpath. `models.invoke/account/limits/recommend` and external renew/fail hooks already seams; direct HTTP provider on Workers, official CLI subscription via authorized remote host only. No provider branching in agent loop. | S import cleanup / third-party, Workers / as touched |
| OSC/desktop/clipboard | Shell, processes, local/remote external runtimes import `inbox/osc` (see §8), a pure wire parser, not notification publishing. Move scanner into a neutral terminal/transport leaf (`push(chunk) → OSC notices`, no subprocess); writers use sibling notification contract. macOS `osascript` (`inbox/src/desktop-notifications.ts:36–64`) stays optional channel. Browser clipboard already `apps/web/src/web/clipboard.ts:32–34`; invite view duplicates it (`views/invite-component.ts:166–168`); share browser helper, no server op for OS clipboard. | S / replaceable, no Worker dependency / coordinate notifications |
| Drafts / CRDT | `spaces/src/{plugin.ts:1,contracts.ts:1,apply.ts:2}` imports draft repo ops and pure `textDiff`; web uses it too (`apps/web/src/web/views/draft-sync.ts:2`). Use `drafts/contracts` and move schema limit there if needed; keep `textDiff` as pure public format helper. Existing create/get/update/remove plus watch, change IDs and cursor semantics are the adapter surface; don't promise arbitrary CRDT/format substitution without wire compatibility proof. | S / third party / as touched |
| Pure utility imports | `project-checks/src/{report.ts:1,runner.ts:3}`, `sessions/src/plugin.ts:2`, `share-links/src/page.ts:1` use `memory/redaction`; `code-intel/src/workspace-edit.ts:6` uses `tools-core/patch`; `plugin-manager/src/claude-code.ts:3` uses `skills/frontmatter`; `codemode/src/tool-mode.ts:1` uses `toolNameOf`. Versioned pure leaf contracts/helpers for shared redaction and wire names when usage warrants; avoid injectable pure algorithms. `assist/src/sessions.ts:1` only imports `DeviceCredentials` Schema from relay/client; use contract export. | S / independent bundles; not separate services / as touched |
| Inbox writers | The graph undercounts string-dispatched writes (`questions.ts:282`, among many). `inbox/src/plugin.ts:4` also uses runs root to observe operation values, not to own them. Use notifications plan's neutral publish contract and separate optional record/delivery; don't duplicate writer migrations here. | S per producer / replaceable / now in sibling plan |

## 4. Worker blocker inventory and test limits

| Layer | Blocking and conditional dependencies; coverage today |
| --- | --- |
| Kernel | No executable FS/spawner/Node references found by static scan; Web Crypto globals are present on workerd. Six kernel probe checks in deployed proof; no new kernel domain work. `packages/transport/test/no-node-imports.test.ts:6–16,52,71–120` guards syntax, not Effect environment requirements. |
| Runtime composition | `profiles.ts:295–337,404,448,503–512,751` starts local data/trust/config, defaults SQLite and optionally reaches file/language hosts and Node server. `config.ts:494`, `config-store.ts:77`, `trust.ts:219`, `runtime-plugin.ts:120`, `owner-token.ts:69`, `doctor-plugin.ts:114`, `backup.ts:29,71,163,256`, `backup-staged.ts:12`, `backup-plugin.ts:65`, `web-app-builtin.ts:44`, `secrets-catalog.ts:251–253` are host behavior/adapters to omit or replace. `lazy-dns.ts:29` imports NodeDns; `profiles.ts:176` imports federation/node, which brings Node SQLite/Crypto. Never rely on dead-code elimination of the full runtime barrel to provide this contract. `backup-archive.ts` streams in memory and is a separate portable piece. |
| Agent loop / runs | UI setup in §2.2 makes both Path/fromFileUrl and docklayout FS hard requirements. Question poll (`questions.ts:234`), run recovery and live progress are not guarantees across DO eviction. Hosted pilot needs real SQL journal + scripted/HTTP model + bounded request or durable re-entry; remote checkout revision, shell and official CLI agent runners are optional. `agent-loop/test/{questions,turn-summary,replay}.test.ts` and `workspace-revision.system.test.ts` do not prove workerd. |
| Threads and storage | `threads/src/plugin.ts:137` checks optional FS/Path only for export-path flow (check behavior without them; ordinary threads already proven); search tries FTS5 then falls back. Storage root uses `SqlClient`; `storage-sqlite/src/{node.ts:1,platform.ts,durable-object.ts:2–8}` distinguish local drivers from DO binding. `threads/test/{search,purge,migrations}.test.ts`, `storage-sqlite/test/storage.test.ts` cover feature behavior locally; port narrower DO assertions for migrations/search/rollback only when in profile. Streams/hibernation not proven by the six allowed CRUD ops. |
| Inbox/notifications | `inbox/src/plugin.ts` core uses SQL/EventBuses; optional desktop adapter requires spawner and `osascript`. Web push uses WebCrypto/HTTP (`web-push/crypto.ts:7`, `plugin.ts:163`), but enabling its UI through runtime builtins can resolve file assets (`builtins.ts:409–415`). `inbox/test/{inbox,web-push-crypto,web-push}.test.ts` and `desktop-notifications.system.test.ts` are separate, no DO center test. Don't import desktop adapter into the hosted bundle. |
| Artifacts / drop | Eager FS/Path and DNS/UI/local source issues in §2.3, even for injected store. `artifacts/test/{artifacts,r2-store,source-guards,model-attachments}.test.ts` tests real semantics separately, not the no-FS DO composition. No `plugins/drop` manifest in graph: sibling `share-drop.md` design to gate, not a shipped blocker. Drop core must use bindings/SQL and bounded payloads; Taildrop, clipboard and file export are optional host adapters, with notification and artifact contracts. |
| Team / invites | Team eager spawner and federation identity in §2.5–6; repo check should be operation-time only. Invites has no direct FS/child/Node imports (`SecureRandom.layerWebCrypto`, SQL); blockers are encoded calls to runtime/config/web app plus member/session/auth transport not provisioned in DO. `team/test/{repo-key,resolve,roster,visibility}.test.ts`, `invites/test/invites.test.ts` use Node SQLite harnesses. No Workers invite/team proof; maintain permission and one-use guarantees on each real adapter. |

## 5. Chunks — first four disjoint, lead owns lockfile/integration

| Chunk | Files (only these; new names are provisional until lead accepts plan) |
| --- | --- |
| A hosted pilot | `packages/runtime/{package.json,src/hosted.ts (new)}`, `deploy/{package.json,src/worker-app.ts,test/worker.system.test.ts}`. |
| B agent loop headless | `plugins/agent-loop/src/{plugin.ts,questions.ts,turn-summary.ts}`, `plugins/agent-loop/test/headless.test.ts` (new). |
| C artifact source | `plugins/artifacts/package.json` (pure `./local-source` export if needed), `plugins/artifacts/src/{plugin.ts,sources.ts,local-source.ts (new)}`, `plugins/artifacts/test/{source-guards.test.ts,headless.test.ts (new)}`. |
| D usage producer | `packages/runtime-contracts/{package.json,src/usage.ts (new)}`, `plugins/observability/{package.json,src/contracts.ts,src/usage-plugin.ts,test/usage-port.test.ts (new)}`, `plugins/{models,agent-runtimes,budgets,pools}/package.json` and only `models/src/models-plugin.ts`, `agent-runtimes/src/turn.ts`, `budgets/src/plugin.ts`, `pools/src/plugin.ts` in those plugins. Coordinate health writer work first. |

1. **A:** Add a failing bundle/composition test first: Worker takes the shared runtime subpath, boots with no `FileSystem` or process spawner, retains host-internal operation denial, and preserves restart persistence/isolation. Add a narrow pilot message append/list case only to the explicitly separate test composition (production allowlist unchanged); use current invocation/ACL semantics, not public anonymous writes. Build import allowlist/banned paths and compare against the original Worker bundle before setting any size threshold. `pnpm exec vitest run deploy/test/worker.system.test.ts deploy/test/relay.system.test.ts`.
2. **B:** Build agent loop with actual in-memory SQLite and real runs/threads/scripted model but no FS/Path/docklayout. First baseline failure should be a missing UI platform service; then run one native turn and check question/summary operation registration. Move eager UI setup behind a host/optional contribution, keep default Node web cards and CLI exposure. `pnpm exec vitest run plugins/agent-loop/test/{headless,questions,turn-summary}.test.ts`.
3. **C:** First use in-memory SQLite and no local services to put/read inline bytes: baseline missing FS. After split, no-FS inline succeeds; `path` fails with a recovery hint. With file source injected, keep real symlink containment and URL/redirect checks and run R2 parity test. `pnpm exec vitest run plugins/artifacts/test/{headless,source-guards,r2-store,model-attachments}.test.ts`. Do not broaden exposure or remote path access.
4. **D:** Test model-backed usage with only an independent recorder contribution registering the canonical contract (no observability default plugin); assert record and no channel exposure for arbitrary writes, same receipt used by budgets/pools. Initial failure can be contract path not exported; once contract exists, fail test if producers still reach root, assert missing-recorder path remains compatible. Keep a thin re-export from old observability path, no parallel operation ID. `pnpm exec vitest run plugins/observability/test/usage-port.test.ts plugins/observability/test/usage.test.ts plugins/models/test/health.test.ts`.

## 6. Do not touch / done / traps

1. No kernel domains, no file/process polyfills in DO, no silent auth/exposure changes, no config/lockfile/manifest regeneration by multiple executors; lead handles shared lockfile once. Keep edits outside `.tmp/plans/notifications.md` and drop/team/invites until their parallel work is coordinated. If a newly discovered shared file is needed, return it to lead instead of making overlapping chunks.
2. Lead: focused failing-first test evidence, build Worker and inspect inputs for local filesystem, Node drivers, subprocess/host paths and provider SDK bloat; run targeted system proofs, then `pnpm run typecheck`, `pnpm run lint`, `pnpm run fmt:check` and repo tests once for the integrated batch. Capture raw/gzip bundle comparison; no arbitrary budget bump. Edge/Alchemy proof remains separate from local workerd.
3. SQL drivers share an interface, not every SQLite build feature; respect transaction/migration ordering and ACLs. HttpRouter Fetch wiring in `deploy/README.md:237–241` avoids the earlier unresolved `HttpEffect` path. `node:`-free bundles can still die from missing `FileSystem`, `Path`, scheduler activation or SQL features. File URL values are not asset paths in workerd. Test absence instead of using permissive shims.
4. Open: choose first production DO surface after pilot (proposed progression: threads + messages → scripted native turn/usage → artifacts and notification sink → invite/membership; do not commit to exposing every plugin). Decide whether hosted profile needs unattended scheduling; if yes, promote §2.7 before triggers ship there. Follow-up accepted gaps belong in versioned deployment/verification plans; this is a proposal, not a status update.

## 7. Implementation-backed import ledger

Root references carrying only operation/schema values (B's implementation is still selected by kernel): `advisor/src/contracts.ts:2`, `agent-loop/src/{compaction,context-report}.ts:2`, `turn.ts:14`; `agent-runtimes/src/plugin.ts:1`; `ai-accounts/src/plugin.ts:1`, `subscription-route.ts:2`; `backlog/src/service.ts:4`, `budgets/src/{engine,plugin}.ts:4`, `checkpoints/src/plugin.ts:3`, `delegation/src/plugin.ts:3`, `federation/src/remote-thread-routes.ts:3`, `goals/src/{plugin,source}.ts:3,2`, `inbox/src/plugin.ts:4`, `reviews/src/reviews-plugin.ts:3`, `triggers/src/{pipeline,sources/kernel}.ts:2`, `spaces/src/{contracts,plugin}.ts:1` (limit is a shared semantic constant). Retarget leaf exports, not another interface. `agent-runtimes/src/{plugin.ts:14,turn.ts:6}`, `compute/src/plugin.ts:5`, `federation/src/sharing.ts:15` mix run authoring helpers and ops; use already public `runs/authoring` and `runs/contracts`. `checkpoints/src/{plugin,rewind}.ts:1` only uses run-kind vocabulary; no new service. `goals/src/source.ts:3` mixes trigger source contract and authoring factory; use the existing plugin authoring boundary or a leaf.

Actual import-through behavior/stable helpers are flagged above. Remaining intentional adapters: `federation/src/node.ts:2–4` embeds threads + Node SQLite for host composition, not a domain caller; `processes/src/supervisor/daemon.ts:4–5` is explicitly Node-side. `compute-{local,docker,hetzner,microvm,ssh}/src/plugin.ts:1–4`, `compute-hetzner/src/cloud-init.ts:1`, `compute-microvm/src/{image.ts:1,scripts.ts:2}` use existing public registration/`Shell`/`Ssh` ports; `compute-boatdev/src/plugin.ts:1` uses the same registration. `external-hooks/src/block.ts:1` uses the composition block-authoring facade, not an implementation. Keep these unless extraction is needed to ship a second adapter. Cross references for high fan-out implementations: event bus `agent-loop/src/{contracts.ts:1,plugin.ts:5}`, `drafts/src/plugin.ts:1`, `inbox/src/plugin.ts:6`, `members/src/{plugin.ts:2,access.ts:16}`, `presence/src/plugin.ts:3`, `threads/src/plugin.ts:2`; OSC `agent-runtimes/src/{process.ts:3,remote-process.ts:2}`, `processes/src/{processes.ts:19,attention.ts:3}`, `tools-core/src/shell.ts:3`. The SQL root conventions and risks are in §1 and §3.

## 8. Plugin runtime import graph

Scan: `rg "from '@maocode/" plugins/*/src`, then TypeScript AST static imports/re-exports and literal dynamic imports versus manifest runtime dependency sets. Codes: `c` contract/authoring facade (includes schemas and existing extension points), `r` package root, `s` other subpath. **`r/s` means inspect, not proof of an implementation call.** Runtime contracts and non-plugin packages are not graph targets. Tests/UI assets outside `src` excluded; operation-ID dispatch noted separately. No undeclared runtime dependency found; brackets show manifest dependencies unseen in `src` at runtime (possibly tests/types, not removal authorization).

```text
acp                 agent-loop:c runs:c threads:c
activity            —
advisor             mcp:c models:r threads:c
agent-loop          events-bus:r instructions:c mcp:c memory:c models:cr observability:c runs:c storage-sqlite:r threads:c tools-core:c
agent-mail          agent-loop:c federation:c inbox:c mcp:c runs:c storage-sqlite:r threads:c
agent-plan          mcp:c storage-sqlite:r
agent-presets       agent-loop:c mcp:c
agent-runtimes      agent-loop:r inbox:cs observability:cr runs:r threads:c tools-core:c
ai-accounts         agent-runtimes:r models:r storage-sqlite:r
artifacts           leftovers:c mcp:c models:c runs:c storage-sqlite:r threads:c tools-core:s web-tools:s
assist              mcp:c relay:s
backlog             agent-loop:c mcp:c observability:c reviews:c runs:r storage-sqlite:r threads:c workspace-jj:c
budgets             inbox:c mcp:c models:c observability:r runs:r storage-sqlite:r threads:c
carrier-iroh        relay:c [federation]
checkpoints         agent-loop:r runs:cr storage-sqlite:r threads:c tools-core:c workspace-jj:c
code-intel          tools-core:cs
codemode            agent-loop:cr models:c storage-sqlite:r [tools-core]
compositions        mcp:c storage-sqlite:r
compute             fleet:c mcp:c observability:c runs:r storage-sqlite:r
compute-boatdev     compute:c
compute-docker      compute:cs
compute-hetzner     compute:cs
compute-local       compute:cs fleet:r
compute-microvm     compute:cs mcp:c observability:c [fleet]
compute-ssh         compute:cs
config              mcp:c
delegation          mcp:c runs:r storage-sqlite:r threads:c triggers:c
discovery           federation:cr mcp:c storage-sqlite:r
drafts              events-bus:r mcp:c storage-sqlite:r
dsh-compat          mcp:c
events-bus          storage-sqlite:r
external-hooks      agent-loop:c compositions:c mcp:c storage-sqlite:r
federation          agent-loop:c mcp:c runs:r storage-sqlite:rs threads:cr
fleet               mcp:c runs:c tools-core:c
goals               mcp:c runs:r storage-sqlite:r threads:c triggers:cr
handoff             mcp:c models:c runs:c storage-sqlite:r threads:c
inbox               events-bus:r observability:c runs:r storage-sqlite:r threads:c
instructions        —
integration-queue   inbox:c mcp:c project-checks:c runs:c storage-sqlite:r threads:c workspace-jj:c
invites             mcp:c storage-sqlite:r
leftovers           —
mcp                 storage-sqlite:r
members             events-bus:r mcp:c runs:c storage-sqlite:r threads:c
memory              storage-sqlite:r
models              observability:cr
observability       activity:c storage-sqlite:r
pairing             mcp:c
participants        federation:c mcp:c storage-sqlite:r
plugin-manager      mcp:c prompt-stash:c skills:cs triggers:c
policies            mcp:c storage-sqlite:r
pools               ai-accounts:c federation:cr mcp:c models:c observability:r storage-sqlite:r
portals             federation:r mcp:c members:c processes:c relay:cs storage-sqlite:r
pr-steward          mcp:c storage-sqlite:r threads:c triggers:c
presence            events-bus:r mcp:c storage-sqlite:r
processes           inbox:cs leftovers:c storage-sqlite:rs threads:c tools-core:c
project-checks      agent-loop:c mcp:c memory:s storage-sqlite:r threads:c
prompt-stash        storage-sqlite:r
references          instructions:c mcp:c storage-sqlite:r
relay               federation:rs mcp:c pairing:c server-clients:r storage-sqlite:r
reviews             mcp:c runs:r storage-sqlite:r threads:c tools-core:c workspace-jj:c
runs                activity:c leftovers:c storage-sqlite:r threads:c
secret-stores       mcp:c
secret-vaults       —
self-improve        mcp:c models:c runs:c storage-sqlite:r threads:c tools-core:c
server-clients      activity:c mcp:c storage-sqlite:r
sessions            memory:s storage-sqlite:r threads:c
share-links         mcp:c memory:s storage-sqlite:r threads:c
skills              mcp:c
spaces              drafts:crs mcp:c storage-sqlite:r
storage-sqlite      —
task-collab         agent-loop:c backlog:c federation:r mcp:c storage-sqlite:r threads:c
team                federation:cr mcp:c storage-sqlite:r threads:c workspace-jj:c
threads             events-bus:r storage-sqlite:r
tools-core          inbox:cs
triggers            activity:c mcp:c runs:r storage-sqlite:r threads:c
watchtower          models:c runs:c storage-sqlite:r
web-app             mcp:c storage-sqlite:r
web-tools           mcp:c
webmcp              mcp:c
workspace-jj        leftovers:c storage-sqlite:r threads:c tools-core:c
```

## Lead decisions

1. User decision: notification operation contract neutral, notification center one adapter. User must: portable/lightweight on Workers/Durable Objects. Four chunks above proposed, not implemented.
2. Historical context: `t:c5eaecb1` informed locating the old deploy proof; current `deploy` source/test supersedes the PoC. `t:d3d4d6e7#12379` corroborates the notification decision stated in the request.
3. **DECIDED — Local hosted proof only.** `deploy/test/fixtures/hosted-worker.ts` uses `makeWorkerApp` with an explicit add-on allowlist. Keep the production Worker allowlist unchanged. Run only in local workerd; no deployment or cloud resources.
4. **Hosted HTTP limit.** Effect's Fetch router retains its abstract `FileSystem` tag and multipart-to-disk code. The Worker provides no filesystem or process service and mounts no multipart route. Operation calls take JSON; the transport's invalid-body error tells callers to send JSON, not multipart. No hosted attachment upload or disk persistence is implied by choosing the Fetch router.
5. **Chunk A local evidence.** Workerd proves bearer-authenticated threads, messages, and prompt-stash operations on DO SQLite, including restart persistence and installation separation. It also checks the emitted graph for host adapters; the handler type requires no service context. With Rolldown minified on macOS arm64, the original production entry was 561,392 bytes (181,337 gzip); after the split it is 559,324 (180,304 gzip). The separate fixture is 531,054 (169,885 gzip); unlike production it omits the relay entry. No live edge rollout.

| Item | Status | Before proceeding |
| --- | --- | --- |
| Widen the production Worker allowlist beyond threads | CANDIDATE | Choose the first operation set, review its authorization and recovery hints, and separately authorize and verify any live edge rollout. |
