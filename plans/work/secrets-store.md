> Status (2026-11-27): **Partly landed; verification debt**. A–D (backend contract, chain, file, admin CLI, OS stores, read-only vaults): pyklmltq, ovltxtsr, luyzmrqw, kpmqosqw, mkvqnwoq, ptmpsnkp, rlnznpun. E/W not established; live proof debt xmltvrpy.

# secrets-store — a place for a pasted key, behind a backend contract, on every OS

Planner: p-secrets, 2026-11-26. Base `main@origin` = `f0efb1d4`. Executors: DeepSeek Flash with
`.agents/skills/plan-and-delegate/references/executor-brief.md` (11 rules). Workspace: `node tooling/agent-workspace/main.ts <name>`,
then `pnpm install --offline --frozen-lockfile`. `node --run <script>` (args after `--`), never `pnpm run`. Test timeout 2 s.
**This plan supersedes `obvious.md` chunk F** (same goal, wider). It keeps F's op id `secrets.set` and output fields so
`obvious.md` chunk E (setup flow, owner of `setup.ts`/`onboarding.ts`) needs no change.

## 1. Goal and evidence (measured on main@origin)

1. `secret:ALIAS` resolves from env only: `packages/runtime-contracts/src/secrets.ts:31` `layerEnvSecrets` reads
   `MAOCODE_SECRET_<ALIAS>` or the `secrets` mapping; wired once at `packages/runtime/src/profiles.ts:438`. One `Secrets`
   tag serves everyone (`plugins/models/src/secrets.ts` re-exports it). Resolution is server-side only (rule 6): 15 callers,
   all in `packages/runtime/src` or server plugins; isolated plugins go through `isolation.resolveSecret` (profiles.ts:496).
2. Setup step `model-account` (`plugins/plugin-manager/src/onboarding.ts:89-106`) asks "Secret alias (the key is read from
   MAOCODE_SECRET_<alias>)"; a pasted key or empty answer fails `plugins/models/src/contracts.ts:69`
   `^secret:[A-Za-z_][A-Za-z0-9_]*$` and prints the Schema path (obvious.md F5 reproduced it). No store exists.
3. Nothing calls the user's `secret` CLI, `op`, `bw`, keychain or `secret-tool` (rg over `*.ts`: 0 hits). Installed here:
   `secret` 2.7.0 (Bitwarden-backed; `secret status --check` exits ≠0 when locked; `secret get <alias>` prints one value),
   `op` 2.40.0, `bw`, `doppler`, `/usr/bin/security`; no `pass`, no `secret-tool`. CI is `ubuntu-24.04` only.
4. Keychain probe (scratch service `maocode-test-plan`, deleted after): `printf 'v\nv\n' | security add-generic-password -U -s S -a A -w`
   → exit 0, value read from stdin (never argv); `find-generic-password -s S -a A -w` returns it byte-exact (sha matched);
   missing → exit 44; `delete-generic-password` → 0. No GUI prompt: `/usr/bin/security` created the item, so it is on the ACL.
5. Baseline: `pnpm exec vitest run packages/runtime/test/secrets.test.ts packages/runtime/test/secrets-catalog.test.ts` → 3/3 pass
   (load 37).

## 2. Research (adopt / adapt / reject)

| Tool | How it stores | Take |
| --- | --- | --- |
| gh CLI | OS keyring via go-keyring; falls back to plaintext `hosts.yml` when no keyring, even without `--insecure-storage` ([cli#7757](https://github.com/cli/cli/issues/7757), [cli#8954](https://github.com/cli/cli/issues/8954)) | adapt: keyring first, but a file fallback must be **named** to the user, never silent |
| go-keyring (gh) | macOS shells to `/usr/bin/security`; Linux D-Bus Secret Service ([zalando/go-keyring](https://github.com/zalando/go-keyring)) | adopt: CLI child process, no native addon |
| Docker | `credsStore`/`credHelpers` → `docker-credential-<name> get/store/erase/list`, JSON on stdin; osxkeychain, secretservice, wincred, pass ([docker-credential-helpers](https://github.com/docker/docker-credential-helpers)) | adopt the shape: one helper per backend, named in config, 4 verbs, value on stdin |
| git | `credential.helper` chain, `get/store/erase`, first answer wins ([git-scm](https://git-scm.com/book/en/v2/Git-Tools-Credential-Storage)) | adopt: ordered chain, first hit wins |
| npm / pnpm | `_authToken` plaintext in `.npmrc`, `${NPM_TOKEN}` env interpolation ([npmrc](https://docs.npmjs.com/cli/configuring-npm/npmrc)) | keep env-first (`MAOCODE_SECRET_*` stays) |
| opencode | `~/.local/share/opencode/auth.json` plaintext ([opencode#5238](https://github.com/anomalyco/opencode/issues/5238)) | reject as default |
| Codex | `cli_auth_credentials_store = file\|keyring\|auto\|ephemeral` ([codex auth](https://developers.openai.com/codex/auth)) | adopt: an explicit `writeTo` setting with `auto` default |
| Claude Code | macOS Keychain; when the write is refused (locked over SSH) `~/.claude/.credentials.json` 0600, same as Linux ([docs](https://code.claude.com/docs/en/authentication)) | adopt: 0600 file fallback, said out loud |
| keytar | archived/deprecated; consumers migrating ([element#1947](https://github.com/element-hq/element-desktop/issues/1947)) | reject |
| @napi-rs/keyring | keyring-rs binding, prebuilt, keytar-compatible ([keyring-node](https://github.com/Brooooooklyn/keyring-node)) | defer: Windows only. On macOS a native addon puts the **node binary path** on the item ACL, so every fnm/nix Node upgrade re-prompts; `/usr/bin/security` is stable |

## 3. Design (decisions for executors; questions in §8)

1. **Contract = operations** in `packages/runtime-contracts/src/secret-backends.ts` (new):
   1. `secrets.backends` query → `{ order: string[], writeTo: string|null, backends: BackendRow[] }`; `BackendRow =
      { id, label, kind: 'os'|'file'|'vault', state: 'ready'|'locked'|'missing'|'unsupported', writable, location, next: string|null }`.
      `next` is the exact command for **this** OS (`secret unlock`, `op signin`, `sudo apt install libsecret-tools`).
      Exposed Tool, CLI `secrets backends`, group `@admin` (reveals paths; rule 11).
   2. `secrets.set` mutation `{ value: Schema.RedactedFromValue(Schema.String), alias?: SecretAlias, for?: slug, replace?: Literal(true) }`
      → `{ alias, reference, store, location }`. Alias = `alias` ?? `<FOR>_API_KEY` (`_2`, `_3` while taken in any backend
      or reference). An existing alias without `replace: true` fails `SecretExists` (hint `--replace`). `@admin`. Description
      ends "Runs only when the user asked."
   3. `secrets.remove` mutation `{ alias, confirm: Literal(true) }` (no default) → `{ alias, store }`; destructive; `@admin`.
      A backend read error fails closed (rule 10): nothing removed.
   4. Internal (exposure `Internal`, in **no** group, never federated): `secrets.lookup {alias}` → `{ value: NullOr(Redacted), store: NullOr(string),
      blocked: {backend,next}[] }`, and per-backend `secrets.backend.get|set|remove|names`, impls matched `match: { keys: [backendId] }`
      exactly like `plugins/compute/src/adapter.ts` `registerAdapter`.
2. **Resolution chain:** env/mapping first (unchanged), then `secrets.lookup` over the declared order. `layerEnvSecrets` gains
   `lookup?: (alias) => Effect<Option<{value, store}>, SecretNotFound>`; profiles.ts passes one that reads `kernelRef`
   (profiles.ts:392) and invokes `secrets.lookup`, mapping **only** `ResolutionError` (plugin off) to `none`. Hot-reload safe:
   it always calls the current generation. `SecretNotFound` gains `hint` (blocked backends' `next`, else
   `mao secrets set <ALIAS>` or `export MAOCODE_SECRET_<ALIAS>`).
3. **Order is declared:** each backend row carries `order` (os 10, vault 20, file 90); plugin config `secret-stores.order?: string[]`
   overrides; `writeTo?: 'auto'|<id>` (auto = first `ready` + writable). Env is not a row and always first.
4. **Namespace** (keychain service / secret-service attribute / file name): `maocode` for `~/.maocode`, else
   `maocode-<first 8 hex of sha256(home)>`, so scratch homes and tests never read the user's items. Tests pass `maocode-test-<random>`.
5. **Built-in backends** (plugin `secret-stores`, on by default, `plugins/secret-stores`):
   | OS | backend | commands (value always on stdin, never argv) | `next` when not ready |
   | --- | --- | --- | --- |
   | macOS | `keychain` | `security add-generic-password -U -s NS -a ALIAS -l "maocode ALIAS" -w` (stdin `v\nv\n`); `find-generic-password -s NS -a ALIAS -w` (44 = none); `delete-generic-password`; names: `dump-keychain` is noisy → keep a names index in the file backend dir (`<home>/secrets/keychain-names.json`, names only) | locked: `security unlock-keychain ~/Library/Keychains/login.keychain-db` |
   | Linux | `secret-service` | `secret-tool store --label="maocode ALIAS" service NS account ALIAS` (stdin); `lookup service NS account ALIAS` (exit 1 = none); `clear …`; `search --all service NS` → `attribute.account = X` lines | missing: `sudo apt install libsecret-tools` / `sudo dnf install libsecret`; no bus (`DBUS_SESSION_BUS_ADDRESS` unset): `use the file backend: mao config set secret-stores.writeTo file` |
   | Windows | `wincred` (row only, `unsupported`) | later: Credential Manager `CredWriteW/CredReadW` (advapi32) via `@napi-rs/keyring` in an opt-in plugin; `cmdkey` cannot read secrets | `export MAOCODE_SECRET_<ALIAS>` (setx) or file backend |
   | all | `file` | `<home>/secrets/store.json` mode 0600 in dir 0700, write temp + `rename`; read refuses mode ≠ 0600 (hint `chmod 600 <path>`) | never; `location` says "plain file (0600)" |
6. **Vaults as integration plugins** (`plugins/secret-vaults`, one builtin per vault, **off by default**, read-only v1):
   | id | detect | ready check | get | unlock (`next`) | install (darwin / linux / win32) |
   | --- | --- | --- | --- | --- | --- |
   | `secret-cli` | `secret` on PATH | `secret status --check` | `secret get <name>` | `secret unlock` | user's Nix profile / – / – |
   | `op` | `op` | `op whoami` | `op read <ref>` (`items: {ALIAS: 'op://v/i/f'}`) | `eval $(op signin)` | `brew install 1password-cli` / apt repo / `winget install AgileBits.1Password.CLI` |
   | `bw` | `bw` | `bw status` JSON `.status == 'unlocked'` | `bw get password <name>` | `export BW_SESSION=$(bw unlock --raw)` | `brew install bitwarden-cli` / `npm i -g @bitwarden/cli` / `winget install Bitwarden.CLI` |
   | `pass` | `pass` | `gpg-connect-agent /bye` | `pass show maocode/<name>` (first line) | `gpg --card-status` or unlock gpg-agent | `brew install pass` / `apt install pass` / unsupported |
   | `doppler` | `doppler` | `doppler me` | `doppler secrets get <name> --plain` | `doppler login` | `brew install dopplerhq/cli/doppler` / install script / `scoop install doppler` |
   Name = config `names: {ALIAS: '<vault name>'}` else the alias. Note in each row: a server started without the vault's
   session (BW_SESSION, op app integration) sees `locked`; the hint says to start `mao serve` from an unlocked shell.
7. **Rule 6:** values only cross `secrets.set` input (client → this server). Lookups, backend ops and `secrets.list` never
   return values; `secrets.*` internal ops are in no exposure group; spans carry `alias` and `backend` only.
8. **Migration:** with no backend config nothing changes: env wins, `MAOCODE_SECRET_*` users see the same results;
   `secrets.list` rows gain `store` (`env` | backend id | `null`).

## 4. Chunks (disjoint files)

| Chunk | Executor | Files (only these) | Starts |
| --- | --- | --- | --- |
| A contract + chain + file backend | exec-1 | `packages/runtime-contracts/src/{secrets,secret-backends}.ts` + `package.json` export, `packages/runtime/src/profiles.ts` (the `layerEnvSecrets` hunk only), `packages/runtime/src/secrets-catalog.ts`, `plugins/models/src/secrets.ts` (hint field), new `plugins/secret-stores/{package.json,src/plugin.ts,src/file.ts,src/register.ts,test/file.test.ts,test/chain.test.ts}`, new `packages/runtime/src/secret-stores-builtin.ts` | now |
| B OS backends | exec-2 | new `plugins/secret-stores/src/{keychain,secret-service,wincred,run}.ts`, `test/{keychain,secret-service}.test.ts` | after A step 2 lands |
| C vault plugins | exec-3 | new `plugins/secret-vaults/**`, new `packages/runtime/src/secret-vaults-builtin.ts` | after A step 2 lands |
| D CLI + exposure | exec-4 | new `apps/cli/src/commands/secrets.ts`, `apps/cli/test/secrets-cli.test.ts`; `packages/runtime/src/exposure.ts` + `packages/runtime/test/exposure-groups.test.ts` (**own commit**) | after A |
| E setup flow | `obvious.md` exec-5 | `setup.ts`, `onboarding.ts` — contract in §5 E | after A |
| W web form | exec-5 (second run) | `apps/web/src/web/views/setting-fields.ts` (secret case only) + the settings message/update module that owns `context.events` | after A |

Lead integrates by hand (shared): `packages/runtime/src/builtins.ts` (two `xxxBuiltin()` lines near :462 + imports),
`apps/cli/src/cli.ts` + `apps/cli/src/command-table.ts` (register `secrets set|remove`), `pnpm-lock.yaml`/workspace links,
`apps/cli/artifacts/*`, `docs/start/quick-start.transcript.txt` (regenerate with `MAOCODE_SCREENSHOTS=1`, never hand-edit),
`plans/17-verification-debt.md`. Never touch: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
`apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`,
`AGENTS.md`, `PRINCIPLES.md`, and every file `obvious.md` chunks A–D, G, H list (`doctor-plugin.ts`, `exposed/load.ts`, `errors.ts`, …).

## 5. Steps

### Chunk A (exec-1)
1. Test first `plugins/secret-stores/test/chain.test.ts` (`@effect/vitest`, scratch home via `FileSystem.makeTempDirectoryScoped`):
   1. env `MAOCODE_SECRET_K=from-env` + file store `K=from-file` → resolve gives `from-env`; 2. env unset → `from-file`, `secrets.list`
   row `store: 'file'`; 3. no backend has it → `SecretNotFound` whose `hint` contains `mao secrets set K`; 4. secret-stores plugin not
   loaded → today's behaviour (`ResolutionError` → env only). Before: fails to import `secret-backends.ts`. Run:
   `pnpm exec vitest run plugins/secret-stores/test/chain.test.ts`.
2. `secret-backends.ts`: schemas and ops of §3.1, `SecretAlias`, `SecretBackendFailure`/`SecretExists` (`Schema.TaggedError`
   with `message` + `hint`), the `SecretBackend` interface `{ id, label, kind, order, platforms, probe: Effect<{state, location, next}>,
   get(alias), names, set?(alias, Redacted), remove?(alias) }`, and `registerSecretBackend(backend)` returning a `secrets.backends`
   finalize row + the 4 matched impls (copy the shape of `registerAdapter`, compute/src/adapter.ts:74). **Lead commits this
   step alone so B and C can start.** Check: `node --run typecheck`.
3. `secrets.ts`: `SecretNotFound` + `hint: Schema.String`; update the 4 constructors (secrets.ts:48, models/src/secrets.ts:28,33,36).
   `layerEnvSecrets` option `lookup` (§3.2). `SecretEntry` + `store: Schema.NullOr(Schema.String)`.
4. `profiles.ts:438`: pass `lookup` built from `kernelRef`; catch only `ResolutionError` (rule 4/5: no blanket `mapError`).
5. `plugin.ts`: `secret-stores` plugin — impls of `secrets.lookup` (walk `order`, skip non-ready, collect `blocked`), `secrets.set`
   (alias generation, `writeTo`), `secrets.remove` (fail closed), `secrets.backends`; a `contribute(installationDoctor).finalize`
   appending finding `secrets` (ok: `<writeTo> (<location>)`; warn when writeTo is `file` on darwin/linux-desktop, hint `next`).
   Platform from `Host` (`@maocode/host`, `Context.Reference`, `.platform`). Spans `secret lookup` / `secret store` with alias + backend only.
6. `file.ts` + `test/file.test.ts`: real files: set → `stat` mode `0o600`, dir `0o700`; round trip; chmod 644 → `get` fails
   `SecretBackendFailure` with hint `chmod 600`; a value never appears in `JSON.stringify` of any op output; value with `\n` rejected.
7. `secret-stores-builtin.ts` (copy `secrets-builtin.ts` shape, `enabledByDefault: true`, permissions `['fs','process','secrets']`),
   `secrets-catalog.ts` fills `store` from `secrets.lookup` (env → `'env'`).
Done A: `pnpm exec vitest run plugins/secret-stores packages/runtime/test/secrets.test.ts packages/runtime/test/secrets-catalog.test.ts` green;
`pnpm exec vitest related packages/runtime-contracts/src/secrets.ts --run` green.

### Chunk B (exec-2)
1. `run.ts`: spawn by absolute path (`/usr/bin/security`, `secret-tool` via PATH lookup), `ChildProcess.make` with stdin
   `Stream` built from `Redacted.value` inside the stream only (pattern: `plugins/ai-accounts/src/cli-runner.ts:40-60`),
   `stdin: 'ignore'` otherwise, `forceKillAfter: '1 second'`, 10 s timeout, stdout bounded 64 KiB, never logged.
2. `keychain.ts` per §3.5 (`platforms: ['darwin']`); `secret-service.ts` (`['linux']`); `wincred.ts`: row `unsupported` with `next`.
3. Tests, opt-in: `keychain.test.ts` runs only when `Host.platform === 'darwin' && MAOCODE_TEST_KEYCHAIN === '1'` (`it.effect.skipIf`),
   namespace `maocode-test-<random hex>`, `Effect.addFinalizer` deletes every alias it wrote; asserts set/get/has/names/remove and
   the value is absent from argv (spawn args array). `secret-service.test.ts` same with `MAOCODE_TEST_SECRET_TOOL=1` on linux.
   Before-proof: run once with the env flag before the impl → fails.
4. CI (lead integrates `.github/workflows/ci.yml`): one step `sudo apt-get install -y libsecret-tools gnome-keyring dbus-x11 &&
   dbus-run-session -- sh -c 'echo pw | gnome-keyring-daemon --unlock --components=secrets && MAOCODE_TEST_SECRET_TOOL=1 pnpm exec vitest run plugins/secret-stores/test/secret-service.test.ts'`.
   If the lead declines CI changes: debt row in plans/17 "secret-tool backend untested in CI". macOS Keychain stays local-only (no macOS runner): debt row.
Done B: `MAOCODE_TEST_KEYCHAIN=1 pnpm exec vitest run plugins/secret-stores/test/keychain.test.ts` green on this Mac, then
`security find-generic-password -s maocode-test-<hex>` → exit 44 (cleaned).

### Chunk C (exec-3)
1. One table `src/vaults.ts` of §3.6 rows; one generic adapter `src/vault-backend.ts` building a `SecretBackend` from a row
   (read-only: no `set`/`remove`); one builtin per row in `secret-vaults-builtin.ts`, `enabledByDefault: false`, config
   `{ names?: Record<string,string>, items?: … (op only), order?: number }`.
2. Tests with a **real** fake vault: a tmp `bin/` dir holding an executable `secret` script (`#!/bin/sh` echoing fixed values per
   argv, exit 1 for `status --check` when `LOCKED=1`), PATH set for the adapter's spawn env. Assert ready/locked rows, `next ==
   'secret unlock'`, get round trip, missing binary → `state: 'missing'` with the install command for the platform. No real vault is called.
Done C: `pnpm exec vitest run plugins/secret-vaults` green.

### Chunk D (exec-4)
1. **Own commit** `feat(runtime)!: put secrets.set, secrets.remove and secrets.backends in @admin`: add the 3 ids to
   `adminOperations` (exposure.ts:215) next to `secrets.list`; `exposure-groups.test.ts` pins them and asserts `secrets.lookup`
   and `secrets.backend.*` are in no group. Denial test: a `@default` token calling `secrets.set` → `OperationDenied`. Before: test fails.
2. `commands/secrets.ts`: `mao secrets set [alias] [--for <provider>] [--replace]` reads the value with `Prompt.Password`
   (`effect/cli`, Prompt.d.ts:948) on a TTY, else the whole of stdin (trim one trailing `\n`); **no value flag**. Prints
   `Stored as secret:ALIAS in <location>.` `mao secrets remove <alias> --yes`. `mao secrets backends` is generated from the exposure.
   Test (`runCliIn`, scratch home, `writeTo: file`): pipe `sk-test-123`, assert stdout has `secret:` and `store.json`, and
   neither stdout, stderr nor `mao secrets --json` contains `sk-test-123`. Before: `Unexpected positional arguments`.

### Chunk E (obvious.md exec-5; contract only)
`model-account`: prompts `provider` (choices) and `key` (new prompt flag `secret: true` → `Prompt.Password`); action
`secrets.set { value, for: provider }` then `plugins.configure` with the returned `reference`. Print
`Your <provider> key is stored in <location>.` Never show "alias", `MAOCODE_SECRET_`, or a Schema path; empty key → `skipped`.

### Chunk W (exec-5)
Secret field (`setting-fields.ts:260-281`): keep the reference input behind a "Use an existing reference" toggle; default
shows a `type=password` input + "Save key" button that sends `secrets.set { value, for: <plugin/provider id> }` and commits
the returned `reference`; then shows `Stored in <location>`. Phone: 44 px targets. Test: the view test beside setting-fields
(drive the real update, value never in the model after save). Screenshot desktop + 390 px (`MAOCODE_SCREENSHOTS=1`).

## 6. Done criteria (lead, after all chunks)
1. `pnpm exec vitest run plugins/secret-stores plugins/secret-vaults apps/cli/test/secrets-cli.test.ts packages/runtime/test/exposure-groups.test.ts packages/runtime/test/secrets.test.ts` → all pass.
2. `MAOCODE_TEST_KEYCHAIN=1 pnpm exec vitest run plugins/secret-stores/test/keychain.test.ts` → pass; no `maocode-test-*` item left.
3. Scratch: `printf 'sk-x' | mao secrets set --for anthropic` → `secret:ANTHROPIC_API_KEY`; `mao secrets` shows `set  keychain`;
   `mao secrets backends` names keychain ready + file; `mao doctor` has a `secrets` finding.
4. `node --run typecheck`, `node --run lint`, `node --run fmt:check` → 0 errors.

## 7. Traps
1. Load ~37: rerun a timeout alone. Tests that spawn `security` set their own timeout with a reason.
2. Never run tests against the default namespace `maocode`; `MAOCODE_TEST_KEYCHAIN` must be opt-in, never default in CI.
3. `security … -w` as last option reads the value **twice** from stdin; `-w VALUE` would put it in `ps`. Values with `\n` are refused.
4. Plugin setups that resolve eagerly at boot see env only (kernelRef is `none` until boot); resolve lazily.
5. `Schema.RedactedFromValue` decodes a raw string; outputs never contain `Redacted` fields except internal ops (no wire).
6. `op` with app integration pops Touch ID on the desktop from a server process; doctor says so.

## 8. Open questions
1. Headless Linux: auto-fallback to the 0600 file (gh/Claude Code style, named in output) or refuse until `writeTo file` is set?
2. Namespace per home (`maocode-<hash>` for non-default homes) — OK, or one `maocode` service for all homes?
3. Windows: `@napi-rs/keyring` (native, prebuilt) in an opt-in plugin, or DPAPI file via PowerShell?
4. Vaults v1 read-only; should `secrets.set` write to `secret-cli`/`op` when it is first in order?

## Lead decisions 2026-11-26 18:50

1. Linux without a session bus: write to the 0600 file and say where, in the same output line (gh/Claude Code style); `doctor` shows it.
2. Keychain service `maocode` for ~/.maocode, `maocode-<hash>` for other homes: accepted (moving a home: `mao secrets` lists what it can no longer read, with the fix).
3. Windows: `@napi-rs/keyring` in an opt-in plugin, later.
4. Vaults read-only in v1; writing to a vault is a later setting (`secrets.writeTo`).
5. Chunk B may add the gnome-keyring + dbus-run-session step to ci.yml.
6. This plan replaces obvious.md chunk F.
