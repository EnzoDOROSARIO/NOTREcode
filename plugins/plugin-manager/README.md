# @maocode/plugin-manager

Plugin management as operations (golden rule 4): add, install, configure, enable, disable, update, sync and remove plugins, apply packs, and walk through onboarding — from the CLI (`mao plugins …`, `mao packs …`, `mao setup`), the web UI (Settings > Plugins, the first-run checklist), an agent tool or an MCP tool, or by editing the files. Every path writes the same files and applies them the same way, and each one says what it wrote and which plugins the new generation added, removed or changed.

It is a runtime built-in (`plugin-manager`, on by default, imported lazily) and reaches the composition root only through `PluginControl` from `@maocode/runtime`.

## Operations

| Operation           | Kind     | What it does                                                                                                                                                                                                                                    |
| ------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plugins.list`      | query    | Every plugin, built-in, installed and hot: status (`enabled`, `disabled`, `failed`, `pending`), version, source, the operations it serves, permissions, unmet requirements (with the fix), pending setup, diagnostics. `query` filters.         |
| `plugins.info`      | query    | One plugin: the config it runs with, its JSON Schema (forms are generated from it), what each config file says, requirements, lock entry, onboarding steps with their check results.                                                            |
| `plugins.install`   | mutation | `{ source, path?, enable? }`: a local directory, a git URL (`git+…`, `github:owner/repo`, `….git`, `#ref` for a branch, tag or commit; `path` for a subdirectory) or `npm:<spec>`. Locks it, enables it, loads it live, returns its onboarding. |
| `plugins.update`    | mutation | `{ id? }`: fetch installed plugins again from their source (a branch moves, an npm range resolves anew); new content loads live.                                                                                                                |
| `plugins.sync`      | mutation | Make the installed plugins match `plugins.lock.json`: fetch each at its locked commit or version and verify its content hash. A mismatch fails and says how to accept the new content.                                                          |
| `plugins.remove`    | mutation | `{ id, confirm: true }` (no default: destructive). Files, lock entry and settings.                                                                                                                                                              |
| `plugins.enable`    | mutation | `{ id, scope? }` (`installation` default, or `project`). Missing requirements fail with `PluginRequirementsMissing` and the command that fixes each; a plugin whose defaults are not a valid config asks to be configured first.                |
| `plugins.disable`   | mutation | `{ id, scope? }`. Refused while an enabled plugin requires it (with the `disable` to run first); the manager never disables itself.                                                                                                             |
| `plugins.configure` | mutation | `{ id, config, scope? }`: validated against the plugin's config Schema; `PluginConfigInvalid` carries one `{ path, message }` per issue. `config: null` restores the defaults.                                                                  |
| `packs.list`        | query    | The built-in packs and those saved under `<home>/packs/*.json`, and whether each is applied.                                                                                                                                                    |
| `packs.install`     | mutation | `{ name \| pack, scope?, confirm: true }`: install missing plugins (from the pack's `source`), enable them and apply the config presets, in one reload.                                                                                         |
| `packs.export`      | query    | The current setup as a pack document: enabled plugins (or `plugins`), installed ones with their source, every non-default config.                                                                                                               |
| `onboarding.status` | query    | `{ plugin? }`: the harness steps (trust this project, a model account, a first thread) and each enabled plugin's steps, each `done`, `todo` or `unavailable`, with a hint, a CLI command and the action operation.                              |

Every write runs only when the user asked (said in its description). With the `mcp` built-in loaded, the plugin marks all thirteen through the exposure convention (`exposeTools`), so they are MCP tools and agent tools; `plugins.remove` and `packs.install` carry `destructive: true`. They are also in the runtime's `@default` client exposure, so the web UI and `mao` reach them over the transport.

## Manifest

A plugin says what it is in `maocode.plugin.json` (or a `maocode` field in `package.json`, which also supplies `version` and `description`). The Schema is `PluginManifest` in `@maocode/runtime`; built-ins carry the same data (`builtin({ manifest })`, minus `id`, `entry` and `config`, which the entry already has).

```json
{
  "id": "greeter",
  "name": "Greeter",
  "description": "Greets people.",
  "version": "1.0.0",
  "entry": "src/greeter.ts",
  "config": "configSchema",
  "requires": { "plugins": ["threads"], "operations": [] },
  "capabilities": { "operations": ["greet.say"], "permissions": ["net"] },
  "onboarding": [
    {
      "id": "greeting",
      "title": "Choose a greeting",
      "hint": "mao plugins configure greeter '{\"greeting\":\"hi\"}'",
      "check": { "operation": "plugins.info", "input": { "id": "greeter" }, "path": "config.greeting" },
      "action": {
        "operation": "plugins.configure",
        "input": { "id": "greeter", "config": { "greeting": "{{greeting}}" } },
        "label": "Save",
        "prompts": [{ "key": "greeting", "label": "Greeting", "default": "hi" }]
      }
    }
  ]
}
```

1. `entry` is the plugin module: its default export is a `definePlugin(...)` plugin; an optional `check` export runs before the swap, as for any hot plugin.
2. `config` names the entry's export holding the config Schema. The manager imports it to validate `plugins.configure` and to publish its JSON Schema. The plugin reads its settings in its setup with `(yield* PluginControl).settingsOf('<id>')`, which follows every apply.
3. An onboarding step is an operation and a check: the check invokes a query, takes the value at `path` and is done when it equals one of `anyOf`, or (without `anyOf`) when it is present (not null, false, 0, "", [] or {}). `action` is what fixes it; `{{key}}` in its input is replaced by the answer to the prompt `key`. A step whose check operation is not loaded is `unavailable`, with a hint to enable the plugin that serves it.

## Files

| File                                         | Who writes it                     | What                                                                                                                                                                                                                                                             |
| -------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<home>/plugins.lock.json`                   | install, update, sync, remove     | Per id: the source as requested, what it resolved to (`commit`, npm `version`), `integrity` (`sha256-…` over every file path and content, `.git` and `node_modules` excluded), the manifest version and entry. Sorted, so the same plugins write the same bytes. |
| `<home>/plugins/<id>/content/<hash16>/`      | install, update, sync             | The plugin's files, immutable and content-addressed: an update is a new directory, never an overwrite.                                                                                                                                                           |
| `<home>/plugins/<id>/<id>.plugin.ts`         | install, update, sync             | The shim the plugin host loads: re-exports the entry from the current content directory, with the integrity in a comment.                                                                                                                                        |
| `<home>/config.json`, `.maocode/config.json` | enable, disable, configure, packs | `plugins.builtin.<id>` and `plugins.installed.<id>`: `{ enabled, config }`. A project file only while the project is trusted.                                                                                                                                    |

Editing those files by hand works too: `plugins.installed.<id>.enabled` decides whether `<home>/plugins/<id>` is a plugin source, `config` is what `settingsOf` returns, and `mao plugins sync` fetches whatever the lockfile lists. A running server picks a hand edit up at its next start (or the next manager operation, which re-reads both files).

## Design decisions

1. **Adopt the plugin host, build the rest.** An installed plugin is a plugin directory whose one `*.plugin.ts` file is a generated shim, so hot reload, the content-addressed history, probation and `plugins.revert` apply to installed plugins unchanged. Fetching, the lockfile and packs are built here (the bb `.bb/plugins.json` packs and Claude Code marketplaces were the reference for the UX; neither has a lockfile with content hashes).
2. **Content-addressed install directories.** Node caches ES modules by URL, so an update that overwrote files in place would keep serving the old transitive modules. A new content directory gives every module of the new version a new URL; the old directory stays for an in-process revert.
3. **Files are the source of truth, and they never lie.** Every change writes the config file(s), the lockfile and shims, then calls `PluginControl.apply` (re-read both files, re-resolve the built-ins and the installed plugin sources, swap one generation make-before-break). If the generation is rejected, every file is put back: the files never describe plugins that are not serving.
4. **Requirements are checked before writing.** `requires.plugins` against what the config enables, `requires.operations` against the registry and the enabled plugins' declared capabilities. Disabling a plugin others require is refused with the commands to run first.
5. **The manager cannot disable itself** (nothing would be left to enable it); the hint names the config key for whoever really wants it off.
6. **Onboarding checks are operations.** A check that reads `plugins.info` must not evaluate onboarding again, so checks run with `CheckingOnboarding` set and `plugins.info` skips step evaluation inside them.
7. **Errors carry the recovery path.** `PluginNotFound`, `PluginRequirementsMissing` (with `missing[].fix`), `PluginConfigInvalid` (with `issues[].path`) and `PluginOperationFailed` all have a `hint`; platform, git, npm and crypto failures are normalized into `PluginOperationFailed`.
8. **One span per unit of work:** `plugin stage`, `git run` / `npm run` / `tar run`, `plugins apply` (runtime).

## Tests

`pnpm exec vitest run plugins/plugin-manager`:

1. `test/manager.test.ts` (unit, real runtime on a home inside the package so the plugin's imports resolve):
   1. installing a local directory writes the lock entry (integrity), the shim and `plugins.installed.greeter.enabled`, serves `greet.say` in the same process and in the next one; list, query and info report it;
   2. configure refuses `{ greeting: '', times: 9, extra: true }` with the three paths and a hint (and a built-in's invalid config, and a config for a plugin that takes none), applies a valid one live, completes the onboarding step, and `null` restores the defaults;
   3. enable/disable apply live for an installed plugin and a built-in (`inbox.list` disappears and comes back); enabling `budgets` with `usage` off fails with `enable it: mao plugins enable usage`; disabling `usage` while `budgets` is on is refused; the manager refuses to disable itself; an unknown id is `PluginNotFound`;
   4. a trusted project disables an installed plugin for itself only (another project still serves it);
   5. `plugins.sync` on a home without the plugin files refetches them with the same integrity, is idempotent, and refuses a source whose content changed (`plugins.lock.json says …`, hint `mao plugins update`);
   6. packs: the built-in ones are listed; `coding-default` is refused in a runtime without `models` (with the hint to add a source); a pack document installs, enables and configures in one reload; `packs.export` round-trips into `<home>/packs`, which `packs.list` reports applied;
   7. `onboarding.status`: trust done, model account to do, first thread done after `threads.create`;
   8. every manager operation is in `tools.list` (MCP) with `plugins.remove` and `packs.install` destructive; with `mcp` disabled the manager marks nothing and the generation still loads;
   9. `plugins.remove` without `confirm` is `InvalidInput`; with it the files, lock entry and settings go and the plugin unloads.
2. `test/git.system.test.ts` (system, spawns git): install from a temp repository at `#main` with a subpath; a second home installing the same ref writes byte-identical `plugins.lock.json`; after the branch moves, `plugins.sync` reproduces the locked commit and `plugins.update` loads the new one live and locks its commit.

CLI and web proofs live with those apps: `apps/cli/test/plugins.test.ts` (recorded output in `apps/cli/artifacts/plugins-*.txt`, `setup.txt`, `packs-*.txt`) and `apps/web/test/plugins.system.test.ts` (screenshots `apps/web/artifacts/plugins-{desktop,phone}-*.png`).

## Open

1. **Installed plugins resolve bare imports from where they are installed.** A plugin importing `effect` or `@maocode/kernel` finds them only when the home sits under a directory whose `node_modules` has them (tests put the home inside this package; the web test imports by file URL). Shipping plugins pre-bundled, or linking the harness's own packages into `<home>/plugins/node_modules`, would remove the constraint.
2. **npm sources are tested against a directory, not a registry.** `test/npm.system.test.ts` installs `npm:<dir>` (npm packs a directory without the registry, `tar` unpacks it, the lock records the version the pack reported, the plugin serves live); resolving a published name and its range pinning still need a registry ([plans/17-verification-debt.md](../../plans/17-verification-debt.md) P2).
3. **A hand edit of `config.json` is applied at the next start** (or the next manager call). Watching the two config files would make it live.
4. **Plugin config changes keep the plugin's version,** so a durable run pinned before a `configure` resumes with the new settings. Folding a hash of the settings into the installed plugin's version would make it a plan change.
5. **The `models` account step replaces the whole `models` config** with one account; the ai-accounts plugin is the place for a richer account flow.
