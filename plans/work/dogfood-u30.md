# dogfood U30: maocode's agent proves the Windows `wincred` row refuses writes (2026-11-30)

A dogfood session on the Mistral Vibe runtime in this worktree: the task below was handed to maocode's own agent, the
supervisor committed only what the agent produced and recorded where the harness got in the way. This file is the
report copy; the same table is in `~/notes-gu30-dogfood-wincred.md`.

**Task (verbatim).** SEC5 in plans/17: `secrets.backends` must report the `wincred` backend as `unsupported` and not
writable on every platform until a Credential Manager integration exists, and a `secrets.set` that names it must refuse
with a hint naming the backends that work here. Write the test first in
`plugins/secret-stores/test/wincred-unsupported.test.ts`, then fix whatever it shows.

**What landed.** `plugins/secret-stores/test/wincred-unsupported.test.ts` (new, 4 tests) and the one source file the
agent's first commit names: `plugins/secret-stores/src/plugin.ts`, the `secrets.set` branch that has no writable target
(lines 223–246). The refusal for a configured backend that cannot be written now names the stores that work here and the
setting that sends the key there:

```text
Store the key in a store that works here instead: file (`mao config set secret-stores.writeTo file`). Run
`mao secrets backends` to see wincred's state and the command that fixes it.
```

and its message reports the backend's own state (`wincred is unsupported, so a new key cannot be stored there`) instead
of the old `wincred is not ready to write to`, which named neither the state nor an alternative. The three `wincred`
row tests — one per platform — were already green on unchanged code and stay as the SEC5 regression guard: the row is
`state: 'unsupported'`, `writable: false`, its `next` names the file backend, and `secrets.backends` reports `writeTo:
file`, so naming wincred in the config cannot make it the target.

Red first, on unchanged code:

```text
$ pnpm exec vitest run plugins/secret-stores/test/wincred-unsupported.test.ts
 FAIL  secrets.set that names wincred > refuses with a hint naming the backends that work here, and stores nothing
AssertionError: expected 'Run `mao secrets backends` to see win…' to include 'file'
  actual: "Run `mao secrets backends` to see wincred's state and the command that fixes it, or set secret-stores.writeTo to another backend."
 Tests  1 failed | 3 passed (4)
```

Green after the fix, with the two neighbouring files (nothing else in the plugin moved):

```text
$ pnpm exec vitest run plugins/secret-stores/test/wincred-unsupported.test.ts \
    plugins/secret-stores/test/chain.test.ts plugins/secret-stores/test/backends.test.ts
 ✓ backends.test.ts (4)  ✓ wincred-unsupported.test.ts (4)  ✓ chain.test.ts (13)   21 passed
```

Gates: `node --run typecheck` (45 affected packages, current), `node --run lint` (0 errors, 911 warnings within caps, no
cycles, knip within caps), `node --run fmt:check`, `node --run regen -- --check` (every generated file current),
`node --run features:check` (the same uncovered `workspace-jj`/`members`/`team` rows as `main@origin`; no new one). The
opt-in `keychain-live` and `secret-service-live` system tests were not run and not edited.

**Verified:** `pnpm exec vitest run plugins/secret-stores/test/{wincred-unsupported,chain,backends}.test.ts` → 21 passed.
**Unverified:** the Windows CLI path end to end — no Windows host here, so `mao secrets set` against a real Credential
Manager (absent) is covered at the operation layer only.

| #  | Friction                                                                                                                                                                                                                                                                                                                                                                                       | Severity | Evidence                                                                                                          | Cheapest fix, and the seam                                                                                                                                                                                                                                                                                                            |
| -- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | `SecretBackend.platforms` is declared and documented ("Elsewhere the row reports `unsupported`") but nothing in `secret-stores` reads it: `rowOf` takes `state` and `writable` from the probe alone, so a backend a plugin registers on the wrong platform reports `ready`. Only `secret-vaults` enforces its own `platforms`. The test could only prove "unsupported on every platform" because `wincredBackend` hard-codes it | Medium   | `packages/runtime-contracts/src/secret-backends.ts:257-267` (`rowOf`); `plugins/secret-stores/src` has no read of `.platforms` | Compare once, in one place: `registerSecretStores` already receives the plugin's options — pass `platform` in and have `rowOf` report `unsupported` with the backend's own `next` when `!backend.platforms.includes(platform)`. Seam: the row's `state`, not the probe.                                                                     |
| 2  | The `wincred` row's own `next` offers `mao config set secret-stores.writeTo file` as the repair, but on Windows the file store is *already* the write target (`secrets.backends` answers `writeTo: file`), so the one command the row proposes changes nothing. The real state is "nothing to do; the fallback is in use" plus "a Credential Manager integration is a later opt-in plugin" | Low      | `plugins/secret-stores/src/wincred.ts:5-6`; this session's `secrets.backends` assertion `report.writeTo === 'file'` | Say what is true for this machine: the row's `next` reads "New keys already go to the plain file store; set `MAOCODE_SECRET_<ALIAS>` instead if you would rather keep it in the environment", and the opt-in plugin stays the last sentence. Seam: `wincredBackend.probe`'s `next` is a constant string, so either it becomes a `SecretBackendProbe` built per home or it drops the claim that something needs doing. |
| 3  | `secrets.backends` hides a configured target it is not using: with `secret-stores.writeTo` set to `wincred`, `arrangeBackends` falls back to the first ready writable row and the report says `writeTo: file` with no field saying the config names `wincred`. A person who set it sees a report that silently disagrees with their file, and only the first `mao secrets set` complains | Low      | `plugins/secret-stores/src/register.ts:28` (`arrangeBackends`'s `chosen?.writable === true && …` fallback)            | Add one field to the report — `configured: string \| null`, the id the config names — and let the CLI render `configured: wincred (unsupported) → using file` when the two differ. Seam: `SecretBackendsReport`, a contract change, so it needs the `secrets.backends` render in the same change.                                          |
| 4  | `SecretStoresOptions.writeTo` is `Schema.String`, so a typo (`wincre`) is accepted by `config set` and surfaces only at the first `mao secrets set`; the new `named === undefined` branch is the only place that says so | Low      | `plugins/secret-stores/src/settings.ts:10`; `plugins/secret-stores/src/plugin.ts:238-239`                              | Validate at write time where the backend list exists: `config.set`'s `around` on this key (or the plugin's own `setup`) refuses an id no row carries, with the ids that exist. Seam: the setting's Schema cannot see the plugin's instance list.                                                                                          |
| 5  | The brief the order cites, `.tmp/briefs/e/dogfood-e5.md`, does not exist in an executor worktree, so the session rules were taken from the order (K23 finding 4, still unfixed)                                                                                                                                                                                                                  | Low      | `cat .tmp/briefs/e/dogfood-e5.md` → no such file                                                                  | Ship the rules inside the order, or point at a path a fresh workspace has.                                                                                                                                                                                                                                                              |
| 6  | The order's `Own:` list forbids `plans/work/README.md`, while the same order's rules require a row there for every new `plans/work` file — a dogfood report cannot satisfy both                                                                                                                                                                                                                  | Low      | this order's `Own:` against its rule 4; the row added for this file                                             | Name `plans/work/README.md` in `Own:` for every dogfood order (the precedent put its row there).                                                                                                                                                                                                                                        |
| 7  | Each new test file in this plugin rebuilds the whole fixture: a scratch home, `fileBackend`, `makeKernel`, `secretStoresPlugin({…})`, the platform. `chain.test.ts`'s `session` and this file's `inSession` are the same thirty lines twice                                                                                                                                                | Low      | `plugins/secret-stores/test/chain.test.ts:30-60`; `plugins/secret-stores/test/wincred-unsupported.test.ts:22-40`    | One `test/session.ts` exporting `inSession({platform, backends, order, writeTo}, use)`, imported by both. Seam: the test fixture, nothing in `src`.                                                                                                                                                                                     |

**Fit.** The seam the order named (`secrets.set`'s "no writable target" branch and the `wincred` row it can never reach)
held: the fix is one computed list and two sentences, with no new operation, Schema or setting, and the row itself
needed no change. The friction is all around that branch: a `platforms` field nobody enforces, a row whose `next` offers
a command that changes nothing, a report that hides the target the config asked for, and a setting whose value is
validated nowhere until a key is pasted.
