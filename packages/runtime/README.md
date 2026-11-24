# @maocode/runtime

The composition root every entry point uses (CLI, server, worker, tests): it reads the configuration, resolves secrets, opens SQLite, builds the kernel with the built-in plugins, starts the plugin host and boot recovery, and, for the server profile, binds the transport. Entry points pick a profile layer and provide the platform (`NodeServices.layer`) once.

## Exports

| Export                                                                                                                              | What                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local(options?)`, `server(options?)`, `worker(options?)`                                                                           | Profile layers. Output: `Kernel`, `Runtime`, `RuntimeConfig`, `TrustStore`, `Secrets`, `SqlClient`, `UsageStore`, `DecisionRing` and the kernel's `DecisionLog`. Need `FileSystem`, `Path`.                             |
| `runtimeLayer(profile, options?)`                                                                                                   | The same, with the profile as data.                                                                                                                                                                                     |
| `ProfileOptions`                                                                                                                    | `project`, `builtins`, `plugins`, `pluginLoad`, `server: { host?, port? }` (process-local override), `sqlite`.                                                                                                          |
| `Runtime`                                                                                                                           | Service: `profile`, `config`, `info`, `recovery` (waits for the boot `runs.recover`), `server` (`{ url, wsUrl }` in the server profile).                                                                                |
| `builtinPlugins`, `builtin(...)`, `BuiltinPlugin`, `RuntimeServices`                                                                | The built-in plugin list as data, and the helper to add an entry with its own config Schema (`plugins` builds it, `load` imports it only when enabled).                                                                 |
| `MaocodeConfig`, `InstallationConfigFile`, `ProjectConfigFile`, `ApprovalMode`, `ConfiguredParticipant`, `SecretRef`, `ServerToken` | Schemas: the effective config (including the local `participant`, `trust` and the `fleet`/`federation` settings) and the two files.                                                                                     |
| `FleetSettings`, `FederationSettings`                                                                                               | The `fleet` and `federation` sections of the installation file, as decoded.                                                                                                                                             |
| `MountedApp`, `MountedRoute`                                                                                                        | A peer-facing HTTP app and its path prefix, for entry points that mount one on the server's address.                                                                                                                    |
| `loadConfig`, `mergeConfig`, `RuntimeConfig`, `InvalidConfig`                                                                       | Load + decode both files once; the pure merge; the effective config as a service for plugin setups; the error (with `file` and `hint`).                                                                                 |
| `runtimePaths`, `loadInstallation`, `TrustSettings`, `PluginSourceName`                                                             | The installation directory and project path, the installation file decoded once (the runtime resolves trust before `.maocode/` may load), the `trust` settings Schema and the stable name of an extra plugin directory. |
| `TrustStore`, `makeProjectTrust`, `trustStatus`, `trustGrant`, `trustRevoke`, `TrustReport`, `TrustInfo`, `TrustError`              | Project trust (plan 08 floor 4, G9): the three operations, the store service, the report Schema (status, source, fingerprint, what would load) and its error.                                                           |
| `Secrets`, `layerEnvSecrets`, `SecretNotFound`, `SecretsShape`                                                                      | `secret:ALIAS` → `Redacted<string>`. Every plugin uses this service (models, transport tokens, tools).                                                                                                                  |
| `runtimeInfo`, `RuntimeInfo`, `Profile`                                                                                             | The `runtime.info` operation and its output.                                                                                                                                                                            |
| `operationsExplain`, `PlanExplanationSchema`                                                                                        | The `operations.explain` operation and its output Schema.                                                                                                                                                               |
| `clientOperations`, `exposureOf`                                                                                                    | The `@default` client allowlist and its expansion. The server profile binds the transport with them; an entry point that binds its own transport uses the same list.                                                    |
| `withLocalParticipant`, `localInvocation`                                                                                           | The configured participant as a `CurrentInvocation` (project scope, fresh correlation id). Wrap local kernel calls with it.                                                                                             |

### Operation

`runtime.info` (query, always loaded, exposed by the server): profile, home, project, the participant local calls run as, database file, plugin load mode and sources, enabled built-ins, approval mode, project trust (`trust: { project, status, source, fingerprint, hint }`, `null` without a project), `bootMillis` and the server address. It carries no secret: tokens are references and are not listed.

`trust.status` (query, exposed by the server): `{ project? }` (defaults to the runtime's project) → `{ project, status: trusted | untrusted | changed, source, fingerprint, trustedFingerprint, reaskOnChange, loads, hint }`. `loads` is what would load: the config file and its top-level keys, the `.maocode/` files (relative to it), the plugin files and the plugin directories (with `exists`). `source` says why it is trusted: a stored `store` grant, `trust.default: "trusted"` (`default`), `MAOCODE_TRUST_ALL=1` (`environment`), nothing to load (`nothing-to-load`), or nothing yet (`none`).

`trust.grant` (mutation) `{ project?, confirm: true }`: records a human grant pinned to the current fingerprint, then loads the project's plugin sources in the running process. An explicit `confirm: true` is required, and only a `human` participant may grant: an agent, bot or service gets `TrustError` with the recovery path to ask a human. `trust.revoke` (mutation) `{ project? }` forgets the grant and drops the project's plugins live; a grant from `trust.default` or `MAOCODE_TRUST_ALL` keeps applying.

`operations.explain` (query, always loaded, exposed by the server): `{ operation, input? }` → the kernel's plan explanation for the caller in the current generation (winning impl, what it shadowed, each guard/decorator/observer with why it sits there, contributions skipped for this caller). It is how the CLI (`mao op run operations.explain '{"operation":"threads.list"}'`), the UI and agents see what a plugin changed; an unknown id fails with `ResolutionError`.

`GET /health` on the server profile's address answers `{ "status": "ok" }` with 200 and needs no token (liveness only: no operation and no data).

## Use

```ts
import { NodeServices } from '@effect/platform-node'
import { Kernel } from '@maocode/kernel'
import { local } from '@maocode/runtime'
import { threadsCreate } from '@maocode/threads/contracts'
import { Effect, Layer } from 'effect'

const program = Effect.gen(function* () {
  const kernel = yield* Kernel
  yield* kernel.invoke(threadsCreate, { title: 'hello' })
})

// A one-shot CLI command: no plugin host, so @maocode/plugin-host is never imported.
program.pipe(Effect.provide(local({ pluginLoad: 'off' }).pipe(Layer.provide(NodeServices.layer))), Effect.runPromise)
```

Run the program inside the layer (`Effect.provide`), not with services copied out of a built context: the kernel reads `DecisionLog` from the calling fiber, so callers must run in the runtime's context.

Adding a built-in (models, tools, agent loop…) is one list entry:

```ts
const models = builtin({ id: 'models', description: '…', enabledByDefault: true, config: ModelsConfig, plugins: config => [modelsPlugin(config)] })
// `load` keeps the module out of a boot that leaves the entry off:
const inbox = builtin({
  id: 'inbox',
  description: '…',
  enabledByDefault: true,
  config: InboxConfig,
  load: async () => [(await import('@maocode/inbox')).inboxPlugin],
})
local({ builtins: [...builtinPlugins, models] })
```

## Configuration

Two files, both optional, decoded once at boot with unknown keys rejected:

1. Installation: `<home>/config.json`. The home is `MAOCODE_HOME`, else `$HOME/.maocode`.
2. Project: `<project>/.maocode/config.json`.

| Key                                                                               | Default                                      | Where                                                                        |
| --------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------- |
| `dataDir`                                                                         | `<home>/data`                                | installation only                                                            |
| `sqlite`                                                                          | `maocode.sqlite` (in `dataDir`)              | installation only                                                            |
| `participant`: `{ id, kind }`                                                     | `{ "id": "local", "kind": "human" }`         | installation only                                                            |
| `plugins.load`: `watch` \| `once` \| `off`                                        | `watch`                                      | both; project wins                                                           |
| `plugins.directories`                                                             | `[]` (extra, relative to the file's base)    | both; concatenated                                                           |
| `plugins.builtin.<id>.enabled` / `.config`                                        | per entry (below)                            | both; per key, project wins; a `config` is replaced whole, never deep-merged |
| `plugins.probation`: `{ windowSeconds, maxDefects }` or `null`                    | `{ 120, 3 }`                                 | installation only                                                            |
| `approvals.mode`: `ask` \| `auto-edit` \| `full-auto`                             | `ask`                                        | both; the **stricter** wins                                                  |
| `trust.default`: `ask` \| `trusted`, `trust.reaskOnChange`                        | `ask`, `true`                                | installation only                                                            |
| `server.host`, `server.port`                                                      | `127.0.0.1`, `7340`                          | installation only                                                            |
| `server.tokens`: `[{ token: "secret:ALIAS", participant: { id, kind }, scope? }]` | `[]`                                         | installation only                                                            |
| `server.expose`                                                                   | `["@default"]`                               | installation only                                                            |
| `fleet`: `{ enabled, listen: { host, port }, leaseTtlMs, heartbeatMs }`           | off, `127.0.0.1`, port `0` (free), 10 s, 1 s | installation only                                                            |
| `federation`: `{ enabled, publicUrl }`                                            | off, derived from `server`                   | installation only                                                            |
| `secrets`: `{ ALIAS: "ENV_VAR" }`                                                 | `{}`                                         | installation only                                                            |

The installation plugin directory `<home>/plugins` is always watched; the project's `.maocode/plugins` and the plugin directories its config declares load only once the project is trusted (see **Project trust** below). `@default` in `server.expose` stands for the client operations (`threads.*`, `messages.*`, `presence.get`, the public `runs.*`, `plugins.*`, `usage.report`, `decisions.recent`, `trust.status`, `runtime.info`, `operations.explain`, and the caller's own `inbox.list/watch/counts/markRead/markAllRead`); list more ids next to it. `ProfileOptions.server` overrides `server.host` / `server.port` for one process without editing the file (`mao serve --port`).

### Project trust

The trust store is `<home>/trust.json`: one grant per canonical project path, each pinning a SHA-256 fingerprint of the project config, every file under `.maocode/` (hooks and plugins included) and the plugin files of the directories that config declares. A missing file trusts nobody. With no grant (and `trust.default: "ask"`), a project is `untrusted`: the runtime loads the installation file only, skips `.maocode/config.json` and project plugin sources, and `runtime.info.trust.hint` says to run `mao trust` to load `.maocode/` from this project. When the `.maocode/` files changed since the grant and `trust.reaskOnChange` is `true` (the default), the status is `changed` and nothing loads until a human grants again; `false` keeps the old grant valid. A project with nothing to load (no `.maocode/` file, no project plugin file) is `trusted` with source `nothing-to-load`, so an ordinary repository never nags. `MAOCODE_TRUST_ALL=1` (also accepted: `true`) trusts every project for this process: the CI escape hatch, documented in the hint of `trust.status` and the operation description; it is never read from a project file.

`trust.grant` applies to the running process: the plugin host starts serving and watching the project sources without a restart, and `trust.revoke` drops them. The rest of the project config (approvals, `plugins.load`, built-in overrides) is read at boot, so those keys apply on the next start. A grant made by another process (a one-shot `mao trust`) is seen at the next boot of a long-running process.

Local calls (CLI commands, the dev app's own calls, and boot recovery) run as the configured `participant`, scoped to the project, with a fresh correlation id; server calls take their participant from the token that authenticated them. Both are visible in `runtime.info`.

Built-ins, in load order: `threads`, `runs` (`{ pollIntervalMillis? }`), `inbox` (`{ directory?, desktopNotifications?: { enabled, command?, kinds? } }`), `usage`, `decisions` on; `tracing` and `budgets` (`{ operations, budgets }`) off. `inbox` sits after `threads` and `runs` because it observes `runs.*` and `messages.send`; its module is imported only when it is enabled, and desktop notifications stay off unless `desktopNotifications.enabled` is `true` (macOS `osascript`, or `command`). Two more are hosted only when the installation file enables them:

1. `fleet` (`fleet.enabled`): the server profile owns a coordinator (a WebSocket listener under `fleet.listen`, short-lived enrollment tokens, leases) and the plugin's operations; `fleet.enroll`, `fleet.workers`, `tests.plan`, `tests.run` and `fleet.run` join `server.expose` so `mao fleet enroll|workers`, `mao tests run` and the transport client reach it. The module is imported only when enabled; `fleet.leaseTtlMs`/`fleet.heartbeatMs` tune recovery (a worker silent that long loses its lease and its shard is rescheduled).
2. `federation` (`federation.enabled`): ensures the installation's Ed25519 key (created on first boot, stored in `data/maocode.sqlite`), loads `federationPlugin` and, in the server profile, mounts `makeFederationApp` on the **same** address as the transport (`/federation/call|watch|import|revoke`). `federation.publicUrl` is the URL peers reach this installation at; without it the address is derived from `server.host:server.port`, which must then be fixed and reachable (a port `0` or a `0.0.0.0` bind without `publicUrl` is rejected at boot). `mao federation id`, `mao share`, `mao accept` and `mao threads remote list` use it.

Errors are `InvalidConfig { file, message, hint }`; the message names the key and the hint the fix (move a key to the installation file, fix the JSON, disable a plugin…).

## Design decisions

1. **One composition root, three profiles.** `local`, `server` and `worker` are one `runtimeLayer` with the profile as data. `server` adds the transport (and federation's app) after boot; `worker` drops hot plugins and boot recovery. The worker daemon itself is `mao worker join` in `@maocode/fleet`: it needs no kernel, storage or server and only dials out. The profile stays for a future worker-side plugin that does need the kernel.
2. **Lifetimes.** SQLite is provided to the kernel **layer** (`Layer.provideMerge`), so one connection lives exactly as long as the runtime, across every generation. The decision ring is provided at the root and merged into the output, so `DecisionLog` is in every caller's context, including the transport's handlers (tested through `decisions.recent`).
3. **Project files cannot widen trust.** Where data lives, who may connect, what is exposed and where secrets come from are installation settings; a project file setting them is rejected with a hint, not ignored. A project may tighten approvals, never loosen them. Everything else follows "project overrides installation", per key.
4. **Built-ins are data.** Each entry has an id, a default, a config Schema and a plugin factory; per-plugin config is decoded at boot, and unknown ids fail. Plugin setups may use `RuntimeServices` (SQL, file system, path, usage store, decision ring, secrets, config, project trust, the federation mount slot); a built-in needing another root service adds it there.
5. **Secrets.** `secret:ALIAS` reads `MAOCODE_SECRET_<ALIAS>` (or the variable `secrets.ALIAS` names) through Effect's `ConfigProvider`, so tests provide their own environment. Values are `Redacted` (they print `<redacted>`), errors name the variable and never a value, and server tokens are resolved once at boot.
6. **Boot order.** Paths + installation config → project trust status → merged config (project skipped when untrusted) → built-ins resolved → SQLite + services → kernel → plugin host first load (watch forked) → `runs.recover` forked → server → `bootMillis` recorded. Recovery waits for the first plugin load so runs pinned on hot plugins resume on the same plan identity.
7. **Lazy imports.** Built-ins declared with `load` (the inbox; the CLI's checkpoints, processes and code-intel), `@maocode/plugin-host` (with `pluginLoad` not `off`), `@maocode/transport` (server profile), the Node SQLite driver (unless another `sqlite` driver is given), and `@maocode/fleet`/`@maocode/federation` (only when their config enables them) are dynamic imports; the rest of the package references them with `import type` only.
8. **Tracing off by default**: one span per call costs about 5× a direct call (observability bench), so it waits for an exporter to need it.
9. **The local identity is configuration, not a constant.** `participant` in the installation file (default `{ id: 'local', kind: 'human' }`) is what a thread author, message author, memory scope and approval check see for in-process calls. The runtime applies it to its own boot work and exports `withLocalParticipant` so entry points wrap theirs; the CLI and the web dev app use the same helper. Server calls stay token-derived, so a local config can never claim a remote identity.
10. **`/health` belongs to the transport, enabled by the profile.** Liveness is unauthenticated and content-free; the runtime's server profile passes `health: true`, while a bare `makeTransportApp`/`serve` stays closed by default.
11. **One address, two apps.** Federation signs per request and needs its own envelope, so the transport cannot express it; the server profile composes `makeTransportApp` and `makeFederationApp` with a path split (`/federation/…` first) behind one `HttpServer`. Both stay plain `HttpServerRequest → HttpServerResponse` effects.
12. **Fleet and federation are built-ins, not entry-point wiring.** Both are installed by config, appear in `runtime.info.plugins.builtin`, and are imported lazily, so an installation that never enables them pays no module evaluation and opens no socket. The coordinator lives in the plugin's generation scope: a reload closes its server and sessions.
13. **Project trust is decided before the project file is read.** The runtime decodes `<home>/config.json`, builds the trust store, asks it about the project, and only then calls `loadConfig`: an untrusted repository cannot even fail boot through a broken `.maocode/config.json`. The plugin host receives every candidate source (installation, `.maocode/plugins`, the directories the project config declares) plus a `sourceTrust` predicate that fails closed; a rejected source is not read, hashed, watched or created. Grant and revoke go through the trust store, which notifies the runtime, so the host adds or drops the project sources in the same generation process while `RuntimeConfig` stays the boot-time view. `trust.default` and `MAOCODE_TRUST_ALL` are the only ways to skip the grant, and both are installation-level (a project file setting `trust` is rejected like `server` or `secrets`).

14. **The inbox drains its observers before storage closes.** The kernel detaches `observe` taps from the call they observe, so a one-shot process that closes right after a run finished closed SQLite under the inbox's write: the row was lost and a warning reached stderr. `drainObserversOnClose` (`src/observers.ts`) wraps the inbox plugin: it counts running taps and, when the generation scope closes (before the storage layer, which the kernel layer is built on), waits until no tap has run for 32 consecutive scheduler turns (a call still finishing during shutdown forks its tap a few turns late), bounded by 2 s. The plugin is unchanged; the kernel change that would make this general is the inbox README's "observer completion".
15. **`RuntimeServices` includes `ChildProcessSpawner`.** The entry point already provides it (`NodeServices.layer`) and the hosted fleet plugin already needed it; built-ins that spawn (desktop notifications, the CLI's processes and code-intel) declare it instead of smuggling it in.

## Measurements

`node packages/runtime/bench/boot.ts 30 <off|once>` (Apple M4, Node 24.11.1, load average ~15 from other agents, so noisy):

| pluginLoad | first boot of the process (wall / reported) | warm boot median / p95 |
| ---------- | ------------------------------------------- | ---------------------- |
| `off`      | 33.8 / 29 ms                                | 3.6 / 8.2 ms           |
| `once`     | 89.0 / 85 ms (imports the plugin host)      | 5.2 / 7.1 ms           |

`import '@maocode/runtime'` took 40–97 ms across the two runs (machine load).

## Tests

`pnpm exec vitest run packages/runtime`:

1. `test/builtins.test.ts`: the default built-ins load in order (`inbox` after `threads` and `runs`) and the inbox records a notification; config turns it off (no `inbox.*` operation) or turns desktop notifications on (`notifications.deliver`'s plan names the channel); a runtime closing right after a run finished still has the run's inbox row at the next boot (fails without the drain); an unknown inbox config key fails the boot.
2. `test/config.test.ts`: merge rules (including the installation-only participant, `trust` and `fleet`/`federation`); defaults and home resolution; JSON, shape, unknown-key, literal-token and project-only-key errors with their hints; a federated installation without a fixed address; unknown built-in ids and invalid built-in config at boot.
3. `test/secrets.test.ts`: convention and mapping, redaction in string/JSON/template, missing-secret error.
4. `test/runtime.test.ts`: the local profile on a temp home creates a thread, runs a registered run kind to completion, records a guard refusal in `decisions.recent`; the configured participant is `runtime.info` and the identity boot recovery runs as; a restart on the same home recovers a run left running (committed step not re-run); a plugin file in `<home>/plugins` loads at boot, and `pluginLoad: 'off'` starts no host.
5. `test/trust.test.ts`: an untrusted project loads neither its plugin nor its config and `runtime.info` says so with the `mao trust` hint; `trust.status` reports the fingerprint and what would load; `confirm: false` and an agent are refused; a human grant loads the plugin and a revoke drops it without a restart; a changed plugin file reports `changed` at the next boot and loads only after a new grant; `reaskOnChange: false` keeps it trusted; `MAOCODE_TRUST_ALL=1` and `trust.default: "trusted"` load without a grant; a trusted project's config applies at boot.
6. `test/server.system.test.ts` (loopback sockets): WS client with a configured token gets token provenance and `runtime.info`; HTTP without/with a wrong token is 401, an unexposed operation 403, `GET /health` 200 without a token; no tokens or an unset secret stops the boot with a hint; with `fleet` and `federation` enabled, `runtime.info` lists both built-ins, `fleet.enroll` is served over the transport, and `/federation/call` is answered by the mounted peer app on the transport's own address.

## Open

1. **Static tokens only.** Tokens are compared by map lookup (not constant-time) and resolved once at boot; rotation needs a restart. Sessions, API keys or signed tokens are other `Authenticate` layers.
2. **Project discovery** uses the given directory (default: current directory); it does not walk up to the repository root. A project plugin directory created after boot is not watched until a restart.
3. **The `worker()` profile is the kernel-on-a-worker seam, unused today.** The daemon that serves a coordinator (`mao worker join`) deliberately has no kernel or storage.
4. **Only one storage driver per entry**: Bun and Durable Object entries pass `sqlite`; the Durable Object profile also needs a non-file `FileSystem` story for plugin directories.
5. **`approvals.mode` has no consumer yet**; the tools plugin's approval guards should read it from `RuntimeConfig`.
6. **Boot recovery failures are logged** (with a hint), not surfaced as a `runtime.info` field.
7. **A project grant applies plugin sources only.** Approvals, `plugins.load` and built-in overrides from the project config still apply at the next boot; another process's `trust.grant` is likewise seen at the next boot. Watching `<home>/trust.json` (or re-reading it per reload) would make both live without a restart.
8. **Project hooks have no loader yet.** The floor says config, hooks and plugins; this runtime gates config and plugin sources. `plugins/workspace-jj` reads `.maocode/workspace.json` directly for its recipe, so a future hook loader (and that recipe, if it is to count as a hook) must consult `trust.status` before running anything from a project.
9. **Fingerprint cost is unbounded per file.** Every `.maocode/` file is hashed on each status check, including on every plugin reload's trust gate; a repository holding large files under `.maocode/` pays for it. A size cap or a cached digest keyed by mtime/size would fix it if it shows up.

## Kernel changes wanted (not made)

1. A kernel-level `DecisionLog` sink that plugins or the kernel layer can install, instead of a fiber reference every caller must carry (observability Open 1): today a caller that runs outside the runtime layer's context silently loses guard decisions.
