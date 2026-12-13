# Dogfood E13 — filtered Config rows and `u`

What this records: the real bug, the red run on unchanged code, the fix, the frames, and one real agent session
(notrecode's own agent, through the codex runtime) given the same brief on a scratch project.

## The bug

`plugins/config/src/tui/config.ts` builds the rows `/` shows from `config.search`. `searchRows` hardcoded
`data: { key, scope: null }`, so the `u` action's `unsetInput` threw the environment sentence on every filtered row:
the installation file behind the value on screen could not be unset, and the sentence blamed the environment even when
an installation or project file set it.

The trap behind the naive fix (copying the whole list's old `scopeOf`, which only looked at `layers`): with
`NOTRECODE_TRUST_ALL=1` and `trust.default: "ask"` in the installation file, the _effective_ source is `env`, and
unsetting the installation file would have silently changed nothing the reader sees. So the policy has to read the
effective `source`, not just the layers.

## Red, on unchanged source (`main@origin` + the new test only)

`pnpm exec vitest run apps/tui/test/config-filtered-unset.test.ts` — 3 failed:

```
× unsets the key the filter found at installation scope, and keeps the other setting
  AssertionError: a value the installation file sets is one this screen unsets:
    expected 'tui.mouse comes from the environment:…' to equal ''
  actual: 'tui.mouse comes from the environment: unset its variable where the runtime starts, or override it with `notre config set tui.mouse <value>`'

× never unsets the file behind an environment value, and names the environment
  AssertionError: the refusal names the environment it cannot edit:
    expected 'trust.default comes from the environm…' to match /by the environment/u

× names the project that does not load instead of calling it the environment
  AssertionError: the refusal names the project layer that does not load:
    expected 'approvals.mode comes from the environ…' to match /does not load/u
```

Case 1 is the bug: the row the filter found cannot be unset at all. Cases 2 and 3 fail on the wording, and case 2 is
also the guard for the trap above: it stays red for any fix that lets a filtered row unset the file behind an
environment value.

## Green

```
pnpm exec vitest run apps/tui/test/config-filtered-unset.test.ts apps/tui/test/screen-config.test.ts
  ✓ apps/tui/test/screen-config.test.ts (2 tests)            — unchanged, the whole list still unsets
  ✓ apps/tui/test/config-filtered-unset.test.ts (3 tests)     — the filtered row unsets; env and an
                                                                unloaded project are refused by name
```

`config.search` really does return `layers` (`EffectiveSetting`), so the screen only had to decode what the operation
already sends: one `scopeOf(setting)` for both lists, reading the layer whose `source` equals the effective `source`,
and the refusal sentence built per source (`env`, a profile, a thread, a project that does not load, a default).

## Frames

Written by `NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run apps/tui/test/config-filtered-unset.test.ts`, 80×24 unless the
name says otherwise:

| file                         | what it shows                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `filtered-mouse.txt`         | `/ mouse` narrows to `tui.mouse`, `false · installation`                                                                  |
| `unset-installation.txt`     | after `enter`, `u`, `u`: the key is gone, `No setting matches`                                                            |
| `filtered-trust.txt`         | `/ trust` on a home whose environment sets `NOTRECODE_TRUST_ALL=1`: `trust.default trusted · env`                         |
| `unset-env.txt`              | the refusal: `! trust.default is set by the environment: change its variable where t…` (the line truncates at 80 columns) |
| `filtered-approvals.txt`     | `/ approvals` with the value only an untrusted project sets: `ask · default`                                              |
| `refused-project.txt`        | the refusal at 80×24, truncated                                                                                           |
| `refused-project-120x40.txt` | the same refusal whole: `! approvals.mode is set by a project that does not load here: \`notre trust\` loads it`          |

## The agent session

- Home: `/tmp/e13-dogfood-home` (scratch), project `/tmp/e13-scratch`, thread
  `83acd085-7fc1-44dd-8a98-118bcff89dcf`, run `7497c515-6a85-4691-b2f9-3aea75f5b215`, agent `codex`.
- Route: `codex exec`, on the codex login already on this machine (`notre accounts detect` → `adopt`; notrecode runs the
  official CLI and never reads its tokens). No new credential, no live config: the live `~/.notrecode` was never written.
- The scratch project held `plugins/config/src/tui/config.ts` (the unfixed file from `main@origin`),
  `plugins/config/src/contracts.ts`, the failing test, and this brief:

```
# Task

`plugins/config/src/tui/config.ts` declares the terminal Config screen. Its `searchRows` (the rows `/` shows,
from `config.search`) hardcodes `scope: null`, so pressing `u` twice on a row the filter found always refuses with
"comes from the environment", even when the installation file set the value.

Fix it the way the whole list already decides: carry the effective source into the same unset policy as `diffRows`.

- `config.search` returns `SearchHit.setting`, an `EffectiveSetting` (see `plugins/config/src/contracts.ts`): `source`
  (the effective layer) and `layers` (every layer that sets the key, weakest first, each with `active` and `location`).
- `config.unset` is unchanged: `{ key, scope }` with scope `installation` or `project`.
- Only an effective editable installation/project value is eligible. A higher-priority env value must never unset the
  lower file behind it. A non-editable source (a home profile, a thread value, a project that does not load) must be
  explained by its own name, never mislabeled as the environment.

The failing test is `apps/tui/test/config-filtered-unset.test.ts` (three cases: installation unset, env refusal,
untrusted project refusal). You cannot run it here: no dependencies. Read it and make the source satisfy it.

Edit only `plugins/config/src/tui/config.ts`. When you are done, reply with what you changed and why.
```

It took 23 steps and ~5 minutes. Its answer, verbatim:

> ## SHOWCASE
>
> 1. ⚠ Updated [config.ts](/tmp/e13-scratch/plugins/config/src/tui/config.ts:30). Search rows now retain layer
>    provenance and share the full list's effective source policy. Only an active installation or project value can be
>    unset; refusals name the environment, home profile, thread, or inactive project as applicable.
>
> ```diff
> - data: { key: hit.setting.key, scope: null },
> + data: unsetDataOf(hit.setting),
> ...
> + if (setting.source !== 'installation' && setting.source !== 'project') return null
> + return setting.layers.some(layer => layer.source === setting.source && layer.active) ? setting.source : null
> ```
>
> 2. Verified: `nl -ba plugins/config/src/tui/config.ts | sed -n '1,150p'` → search layers and source-specific
>    refusal logic are present. Unverified: `config-filtered-unset.test.ts` was not run; dependencies are unavailable.

### What the session decided, and how it compares

| decision                                | the agent                                                                                               | this change                                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| decode `layers` in the filter's setting | yes, `Schema.Array(Layer)`                                                                              | yes                                                                                                              |
| one policy for both lists               | yes, `unsetDataOf` on `diffRows` and `searchRows`                                                       | yes, `unsetData(setting)`                                                                                        |
| eligibility                             | effective source must be `installation`/`project` **and** an active layer must name it                  | the same                                                                                                         |
| env trap                                | avoided (source first)                                                                                  | avoided                                                                                                          |
| refusal wording                         | one branch per source, no next step for most (`a project that does not load because it is not trusted`) | one branch per source, each with the next step (`notre trust` loads it, edit that profile, change that variable) |
| result on the acceptance test           | **passes 3/3** (I copied its file in and ran the test)                                                  | passes 3/3                                                                                                       |

Its file, as it left it, also left an unreachable `installation` refusal branch and a `refusalSource` derived from
`layers` instead of the effective source; the version landed here names the source directly and keeps the sentence
next to the row that cannot use `u`.

### Friction worth reading (not fixed here, outside this order)

1. Four of the session's tool calls were `ast-outline` and `comma ast-outline`, and neither is on this machine's
   `PATH`: an instruction outside the scratch project (a skill in the user's agent configuration) sent the agent after
   a tool the project it was given does not have, so its first minute went to recovering with `rg` and `sed`.
2. Nothing hands an agent a _runnable_ slice: the scratch project has no dependencies, so the agent could not run the
   failing test it was given and had to reason from the source alone. A dogfood brief that says "run this one test" has
   no way to make it true outside the repository.
3. Every reply it streamed began with "OUGABOUGA" and the whole answer came back as a `## SHOWCASE` block: the same
   leaked skill renamed the task's report shape, which the brief never asked for.
4. `notre chat` warned that an external CLI in ask mode "refuses every tool it would ask about" and named
   `--permission-mode full-access`, which `notre chat` does not take as a flag (`notre chat --help` has none). The tools
   ran anyway, so the warning says less than it means; the flag it recommends does not exist where it says it does.
