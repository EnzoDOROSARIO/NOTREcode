# QA report — plugin management, CLI on macOS (`gd4-dogfood-plugins`)

2026-12-01. Surface: **plugin management from the CLI** — `mao plugins list / add / configure / enable / disable /
update / revert / remove / history / permissions / onboarding / conformance / isolation / discover / whats-new`, a pack
(`packs preview | install | list | export | remove`), the presets document (`presets catalog`, `presets list`) and what
differs from the defaults (`config diff`, `config change`, `config export`, `config import`, `packs export`). Host: this
Mac (Darwin, 16 cores, load average 10 during the session because four other agents ran on it — see Limits). Build under
test: `0ed5dd56023c` on branch `gd4-dogfood-plugins`, `node apps/cli/build.ts --no-binaries`, bundle
`apps/cli/dist/mao.mjs`, built once and never rebuilt during the session.

Scratch state: `MAOCODE_HOME=~/fleet/tmp/qa-plugins-2026-12-01/home` (a second home `home2` for the import round trip),
project `~/fleet/tmp/qa-plugins-2026-12-01/proj`, plugin sources copied from `docs/guide/hello-plugin` into
`sources-hello` and a second id `sources-hello2`. Driven by hand in a non-interactive shell, `</dev/null` on every
command, exit codes read out loud. Isolation proof: `ls -la ~/.maocode` before and after (unchanged, only `cache`), no
`mao serve` was started at all in this session — no port, in particular not 7340 — and every process started was one
short-lived `node …/mao.mjs` whose PID was never backgrounded.

## Blocker / Major

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1 | `mao plugins install ../sources-hello`, `mao plugins install ../sources-hello2` (both serving), then `mao plugins revert 5` (version 5 is `hello`'s) | `reverted to version 5 (now version 8, generation 3): hello2` — and afterwards `⨯ hello2 installed 1.0.0 failed … hello2 is enabled but not serving`. On disk `plugins/hello2/hello2.plugin.ts` is **gone** (`find plugins -maxdepth 2 -name '*.plugin.ts'` → only `plugins/hello/hello.plugin.ts`), and `plugins/hello2/content/d9de5eb0fbadfec3/src/plugin.ts` holds **hello's** source (`settingsOf('hello')`). `plugins history` #8: `active ["installed-hello/hello.plugin.ts"]` | Reverting one plugin's version changes that plugin and leaves every other installed plugin alone | blocker | open |
| 2 | `mao plugins disable hello --project`, then `mao plugins list hello` and `mao hello greet Ada` | `disabled hello for this project` / `…/proj/.maocode/config.json: plugins.installed.hello.enabled = false` / `generation 3: -hello`, and the file really holds `{"plugins":{"installed":{"hello":{"enabled":false}}}}` — yet `mao plugins list hello` answers `● hello installed 1.0.0 enabled` (`"status": "enabled"` in `--json`, no project field at all), `mao plugins info hello` drops its `project config:` line entirely, and `mao hello greet Ada` still answers `Howdy Ada` | A project-scoped disable shows in the list, in `info`, and stops the plugin for that project | high | open |
| 3 | `mao plugins conformance hello` (an installed plugin that fails `isolated-grants`) | `hello (installed): fails` … `FAIL isolated-grants` … then `EXIT=0`; `--json` prints `"passed": false` and also exits 0. `mao plugins conformance config` (a pass) exits 0 too | A report whose own first line is `fails` exits non-zero, so a script or CI step can gate on it (this is exactly what `cli.verdict` exists for, and `mao doctor` does) | high | fixed — see Fixes 1 |
| 4 | `mao plugins configure hello '{"greeting":"Hi"}'`, `mao config export --out ../export2.json`, then on a fresh home `mao config import ../export2.json --apply --yes`, then the command its hint prints | Export: `wrote ../export2.json: 0 settings`, `settings: []`, and the `hello` row has no `config` and no `grant` (`Object.keys` = id, name, description, kind, status, version, source, exposes, calls, permissions, missing, placement, configurable, onboarding, diagnostics) although `plugins info hello` reads `installation config: enabled true, config: {"greeting":"Howdy"}`. Import on the other home: `unknown plugin hello: hello is not installed here: install it (\`mao plugins install hello\`), then import again; its settings are skipped until then.` / `Nothing was written. 0 changes would apply: re-run with apply and confirm (\`mao config import <file> --apply --yes\`).` — even though `--apply --yes` was passed. The printed command fails: `mao plugins install hello` → `error: hello is neither a directory, a git URL nor an npm package` (exit 1) | The exported document carries what the plugin runs with (its config and grant), the import hint names a command that runs, and an `--apply --yes` run does not ask to be re-run with `--apply --yes` | high | open (hint fixed — see Fixes 3; the missing `config`/`grant` fields are unchanged) |
| 5 | `mao presets list` on a home with the guide's own `hello` plugin installed, then `mao doctor` | `[04:41:15.600] WARN (#6): plugin files were not loaded: contributions target unknown operation tools.exposed. Fix the plugin file, or inspect plugins.history and use plugins.revert.` — and `plugins history` records a new `rejected … contributions target unknown operation tools.exposed` row on **every** such boot (`3 plugin versions failed to load` after two runs), so `mao doctor` goes red and grows a row each time. The plugin file is untouched and correct: `mao hello greet Ada` still answers, and `plugins list` from another command shows it enabled. Only some boots do it (`presets list` does, `plugins list`, `config diff`, `doctor`, `hello greet x` do not) | An installed plugin is not rejected because an unrelated command's boot happens not to include the `mcp` plugin; `exposeTools` (the pattern the authoring guide prints) either loads everywhere or is refused once with a sentence that names that cause | high | open |

## Minor

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 6 | `mao plugins history` with two installed plugins | `#1 2026-12-01T03:36:32.696Z good` … `#5 … good (changed installed-hello/hello.plugin.ts)` — no plugin column. Only a rejected row happens to name a plugin because its reason carries the file name. The `plugins list` hint for a plugin that does not serve says to run `plugins history` and then `plugins revert` | Each row names the plugin it belongs to, so `plugins revert <n>` is not guesswork | medium | open |
| 7 | `mao plugins configure hello '{"greeting":""}'` | `error: the config of hello is invalid: greeting: Expected a value with a length of at least 1` / `hint: \`mao plugins info hello\` shows the config Schema; fix the reported keys and try again.` — `mao plugins info hello` does not show a Schema, it prints `config {"greeting":"Howdy"}; schema: mao plugins info hello --json`. The sibling no-argument error names `--json`: `hint: Pass the config as JSON (or - for stdin), or --reset for the defaults; \`mao plugins info hello --json\` shows its configSchema.` | The hint names a command that shows the Schema | medium | fixed — see Fixes 2 |
| 8 | `mao config diff` after `mao plugins disable backlog` and with two installed plugins | `backlog` / `backlog.enabled = false  [installation]  default false` — a row claiming to differ from its default while printing the same value on both sides; and no row at all for `plugins.installed.hello` / `hello2`, whose `config {"greeting":"Howdy"}` and `trusted` grant never appear (`config export` has `settings: []` too) | "What differs from the defaults" is one list: switches, installed plugins, their config and their grant | medium | open |
| 9 | `mao plugins discover hello` | `error: no catalog at /home/astahmer/fleet/wt/gd4-dogfood-plugins/docs/site/src/generated/catalog-projection.json` / `hint: Build one with \`node --run docs:build\` in the maocode checkout …` (exit 4). The build itself only says `setup app: dist/ built without a catalog (run node --run docs:build, then rebuild, to include it)` | `discover` answers, or the build fails loudly; a hint that names a path inside a checkout is a dead end for anyone who installed a release | medium | open |
| 10 | `mao presets catalog`, `mao plugins isolation` | Both print raw JSON on the human channel (no `--json`): `[{ "name": "essentials", … }]` and `{"sandbox": "available", …}` — while `plugins list`, `info`, `history` and `packs list` render tables | A generated command with a human render, like its neighbours | medium | open |
| 11 | `mao plugins install ../sources-hello --grant trusted` on an already-installed plugin | `installed hello 1.0.0 (sha256-46f48d3e374a…)` + `generation 3: ~hello` — the same summary as the first install; nothing says the trust tier changed. `mao plugins info hello` has no trust line either; only `mao plugins permissions` says `hello in-process installed / granted trusted` | The line that changed (grant `[]` → `trusted`) is named, as every other plugin change names its file and value | medium | open |
| 12 | `mao plugins add hello` (already installed), `mao plugins onboarding hello` | `error: hello is neither a directory, a git URL nor an npm package` / `hint: Pass a local directory, a git URL … or npm:<package>.` — the command's own help says "Install a plugin, then walk through its onboarding steps". Then `mao plugins onboarding hello` prints nothing at all (`EXIT=0`) | A sentence that the plugin is installed and which command walks its onboarding; and `onboarding` answering "no onboarding steps" instead of a blank screen | medium | open |
| 13 | `mao presets --help` | `DESCRIPTION` / `Exposed operations under presets.* (each one a command generated from its input schema).` — every other group has a human summary (`Packs: plugins and config presets, agents, skills…`) | A sentence about what `presets` is for | low | open |
| 14 | `mao plugins list hello2` on a home where it is not installed | `no plugin matches hello2` (`EXIT=0`) | A query that names one plugin and finds none exits non-zero, or the exit code is documented | low | open |
| 15 | `mao plugins history` | The two-line footer (`\`mao plugins history --json\` has the whole reason; \`mao plugins forget\` drops the versions that never served`) is printed under the newest row only, so it reads as that row's continuation | A footer separated from the table | low | open |
| 16 | `mao plugins conformance hello`, the `FAIL isolated-grants` finding | One paragraph of BridgeFault prose, truncated mid-word: `… @maocode/kernel is not provided by this maocode process: this shim is for a plugin file maocode loads: a "*.plugin.ts" under the installation or project plugins directory, or an installed plugin. Run it through mao (mao tools, mao ops run, mao serve), or install the package next to the plugin t → Request every capability …` | One sentence saying what to change | low | open |
| 17 | `mao plugins list` timings (see Evidence) | An installed plugin costs about 0.7 s on every one-shot command: `plugins list` 1 274–1 706 ms on a home with no installed plugin, 2 749–3 393 ms with the two hello plugins, `mao --version` 66–88 ms on the same machine | Unchanged by an installed plugin that is not involved in the command | low | open |

Ranked worst first. If the list has to be cut, #13–#17 are polish and can wait; #1 is the only one I would call
release-blocking.

## Checked and NOT a problem

- **`plugins disable` then `enable`, then `info`** (a known regression): `disabled hello` → `○ hello installed 1.0.0
  disabled 0 of 1 enabled`; `enabled hello` → `● hello … 1 of 1 enabled`; `plugins info hello` reads `status enabled`
  and `config {"greeting":"Howdy"}`. Works.
- **Every CLI change names its file and value**: install (`plugins.lock.json: hello: sha256-…`, `plugins/hello/
  hello.plugin.ts: written`, `config.json: plugins.installed.hello.enabled = true`, `generation 3: +hello`), configure
  (`plugins.installed.hello.config = {"greeting":"Hi"}`, `generation 3 (no plugin changed)`), `--reset` (`plugins.
  installed.hello.config removed`), disable/enable (`-hello` / `+hello`).
- **Config validation is a real Schema check with a hint** for both failure shapes (empty string, excess key) and treats
  `-` as stdin.
- **A pack round-trips exactly**: `packs preview ../hello-pack` → `~ plugin plugin hello (installed), enabled, config
  {"greeting":"Hi"} [plugins.configure]` + `nothing applied yet`; `packs install … --yes` → `1 changed`, both config
  files listed, `packs/installed/hello-pack.json: 1 item recorded`, `packs/before/installation.json: config files before
  the pack recorded`, and `undo: mao packs remove hello-pack`; `hello greet Ada` then answers `Hi Ada`; `packs remove
  hello-pack --yes` → `restored plugin hello` + `plugins.installed.hello.config = {"greeting":"Howdy"}` and `greet`
  answers `Howdy Ada` again.
- **`packs export` is the portable document `config export` is not**: `packs export hello-setup --save` writes the
  `hello` row as `{"id":"hello","source":"…/sources-hello","config":{"greeting":"Howdy"},"lock":{…,"integrity":
  "sha256-46f48d3e…","version":"1.0.0","entry":"src/plugin.ts","grant":["trusted"]}}` — config, grant, integrity and
  version all present, 60 plugin rows.
- **Missing arguments answer in a sentence**: `packs export` with no name → `error: mao packs export needs <name>` +
  help (exit 2), and `--json` gives `{"code":"missing_required", …}`.
- **Remove is guarded**: `plugins remove hello` → `error: removing hello needs a confirmation` + `Re-run mao plugins
  remove hello --yes` (exit 1).
- **`plugins update` says a no-op is one**: `hello: up to date`.
- **A failed install names its own cause**: installing a deliberately broken second plugin gave `error: the new plugin
  set was not loaded: setup failed for installed-hello2/hello2.plugin.ts … BridgeFault: the settings of hello is not
  available to an isolated plugin; ask the user to grant it "trusted" …` + `hint: The previous plugins keep serving…`
  and the version was recorded `rejected` with the file named — the lesson of the 2026-11-28 Linux session holds.
- **`plugins isolation` is honest on this host**: `{"sandbox":"available","detail":"/usr/bin/unshare --user
  --map-root-user --net","refused":[],"ok":true}` (WSL-ish sandbox on the Mac, as reported).
- **`plugins whats-new` with nothing new**: `Nothing new: every change note of the plugins here is read.`

## What worked (do not regress)

- Install from a directory, then **call** the plugin: `installed hello 1.0.0` … `mao hello greet Ada` → `Hello Ada`, and
  after `plugins configure` → `Howdy Ada`. The whole loop is three commands and every one says what it wrote.
- `plugins list <query>` is a table with three status glyphs (`●` enabled, `○` disabled, `·` settings only, `⨕`
  failed), a per-plugin hint when one is enabled but not serving, and the count line `59 of 89 enabled`.
- The **pack** is the one place where "a shareable setup" is done right: preview never writes, install records what to
  undo, remove restores the previous values, and the document carries config, grant and integrity.
- Config scope is legible: `plugins configure hello … --project` and `plugins disable … --project` write
  `<project>/.maocode/config.json` and say so; `plugins info` distinguishes `installation config` from `project
  config` (when the project value is the default).
- Every refusal I hit carried a next step that works, except the ones filed above (#4, #9, #12).

## Open question I could not settle

Whether finding #1 is "revert restores the whole installation's file set" by design: `plugins.revert` merges nothing,
so a version recorded before a plugin existed deletes that plugin's file (`history.restore` ignores keys the target
version does not hold). The existing test refuses only a version with **no** file at all
(`packages/plugin-host/test/revert.test.ts`, "a version that holds no plugin file is refused instead of deleting every
plugin this installation has"), which reads like the same bug one case narrower. The check that would settle it: install
plugin A, boot, install plugin B, boot, revert to A's first version, and assert B's file still exists — that is the
failing-first test this finding needs, and it decides whether the fix is "merge the disk set" or "refuse with a hint".

## Evidence

Timings, three runs each, this Mac, **load average 10.28 / 8.40 / 7.54 while four other agents ran here** — indicative,
not a benchmark (`bench/` owns real numbers):

| Command | Home | Wall (ms, 3 runs) |
| ------- | ---- | ----------------- |
| `mao --version` | `home` | 76, 88, 66 |
| `mao plugins list` | `home2` (no installed plugin) | 1 706, 1 472, 1 274 |
| `mao plugins list` | `home` (hello + hello2 installed) | 2 792, 2 749, 3 393 |
| `mao plugins info hello` | `home` | 4 622, 3 339, 3 270 |
| `mao plugins history` | `home` | 2 566, 3 556, 2 979 |

No screenshots: this session is CLI-only. Every verbatim line above was copied from
`~/fleet/tmp/qa-plugins-2026-12-01/logs/session.log`, which was deleted with the scratch home at the end of the session.

## Limits

- One host (macOS), one surface (CLI). The web Settings › Plugins and the TUI `/plugins` views were not driven; the
  2026-11-29 Linux session covers them.
- `mao plugins discover` was filed from its failure only: I did not run `docs:build` and rebuild, because that changes
  the build under test mid-session.
- No model account was ever used and no turn was run: `mao setup`, threads and the agent loop are out of scope here.
- The machine was under load average 10 for the whole session (four parallel agents), so the timings above are upper
  bounds and the ~0.7 s-per-installed-plugin figure in #17 needs a quiet rerun.

## Fixes landed

Fixes are numbered; the finding rows above name them (`fixed — see Fixes 2`).

| Fix | Finding | Commit | What changed |
| --- | ------- | ------ | ------------ |
| 1 | #3 | `e8c0e41ec` | `plugins.conformance` answers `passed`, and a query whose result is a verdict now declares it (`cli.verdict`, the mechanism `mao doctor` uses): `mao plugins conformance hello` exits 1 with the report still on stdout, `--json` included. Red first in `plugins/plugin-manager/test/conformance.test.ts`. |
| 2 | #7 | `32fda8f9d` | The invalid-config hint named `mao plugins info hello` for a Schema that command only prints under `--json`; it now names the same command as its sibling no-config hint (`mao plugins info hello --json`), and the recorded transcript follows. |
| 3 | #4 (hint only) | `0a9d4cf6b` | `config.import`'s unknown-plugin hint no longer names `mao plugins install acme` (refused: `acme is neither a directory, a git URL nor an npm package`). It names the forms an install takes, and when the document's `plugins.installed` row carries a `source`, that exact command (`mao plugins install npm:@acme/plugin`). Red first in `plugins/config/test/config.test.ts`, then driven on the rebuilt bundle: `mao config import ../export2.json` on a fresh home printed `install it from the document's own source (\`mao plugins install …/sources-hello\`)`, and pasting that line installed `hello 1.0.0`. |

Each commit: `node --run typecheck`, `node --run lint`, `node --run fmt:check`, the touched suite, and
`node verification/src/scratch/main.ts map --check` (116 features cover all 761 operations) clean; no operation was
added, so `features:check` had nothing to follow.

## Remaining work orders

Each is mechanical: the failing-first test, the fix, and the gate. Own = the directory that holds the fix.

| # | Own | Failing-first | Landing |
| - | --- | ------------- | ------- |
| 1 | `packages/plugin-host` (revert in `plugin-host.ts`, `history.restore` in `history.ts`) | `packages/plugin-host/test/revert.test.ts`: install A, boot, install B, boot, `pluginsRevert` to A's first version → B's file and B's call still work | merge the disk file set into the restored one (or refuse with a hint naming `plugins remove`), then the 2026-11-29 revert assertions still pass |
| 2 | `plugins/plugin-manager` (`--project` write) + `apps/cli` (`excluded`/project column in `plugins.list`) | `apps/cli/test/plugins-project-scope.test.ts`: `plugins disable hello --project` → `plugins list hello --json` has `"status": "disabled"`, `mao hello greet x` fails with a hint | the project document must be read by the loader that decides what serves, and `plugins.list` must report it |
| 4 | `plugins/plugin-manager` (export row) + `config` plugin (`import` apply hint) | extend `config export`'s test: an installed plugin with a non-default config exports that `config` and its `grant`; an `--apply --yes` import of a document with nothing importable does not answer `re-run with apply and confirm` | add `config`/`grant` to the exported row, and make the no-change hint name what was skipped. Fixes 3 (`0a9d4cf6b`) covered only the install command in that hint |
| 5 | `packages/plugin-host` (load) or the `presets` command's capability set | `apps/cli/test/presets.test.ts`: install the guide's hello plugin, run `mao presets list`, assert empty stderr and that `plugins history` gained no `rejected` row | either add `mcp` to that boot's capabilities or tolerate an absent `tools.exposed` on load (as `whenLoaded` does for built-ins) |
| 6 | `plugins/plugin-manager` (`plugins.history` render) | `apps/cli/test/plugins-history.test.ts`: two plugins with versions → every row carries its plugin id | add the column; the `revert` hint then names the id |
| 7 | `config` plugin (`config.diff`, `config.export`) | `apps/cli/test/config-diff.test.ts`: a switch set to its default value leaves no row; an installed plugin's config appears | drop equal-to-default rows, add installed plugins as rows |
| 9 | `apps/cli` (build) + `plugins/plugin-manager` (`discover`) | `apps/cli/test/plugins-discover.test.ts`: a bundle built without a catalog answers with a sentence that names no checkout path | ship the catalog in the bundle or fail the build |
| 10 | `plugins/plugin-manager` (`presets.catalog`, `plugins.isolation`) | `apps/cli/test/render-parity.test.ts` gains both commands: no `{` at column 1 of the human output | add `render: { _tag: 'Text', … }` to both |
| 11 | `plugins/plugin-manager` (`plugins.install` render) | `apps/cli/test/plugins-install-grant.test.ts`: a re-install with `--grant trusted` names the grant that changed | render the grant delta |
| 12 | `plugins/plugin-manager` (`plugins.add`, `onboarding.status` render) | `apps/cli/test/plugins-onboarding.test.ts`: `plugins add <installed id>` names `mao plugins onboarding <id>`; `onboarding <id>` with no steps answers a sentence | one sentence each |
| 13 | `plugins/plugin-manager` (group description) | `docs/test/command-mentions.test.ts` already walks group help: assert `presets --help`'s description is not the generator's boilerplate | declare the group summary |
| 14 | `apps/cli` (exit codes) | `apps/cli/test/plugins-list-query.test.ts`: `plugins list <unknown>` exits non-zero with the `plugins discover` hint | set a verdict or an explicit failure |
| 15 | `plugins/plugin-manager` (`plugins.history` render) | same file as #6: the hints are a footer, separated by a blank line | render order |
| 16 | `packages/plugin-host` (isolation finding text) | `plugins/plugin-manager/test/conformance.test.ts`: a finding's message is one sentence | truncate the BridgeFault cause to its first sentence |
| 17 | `packages/plugin-host` (isolation spawn) | `bench/plugin-boot`: one installed plugin's cost per one-shot command | measure on a quiet machine first |
