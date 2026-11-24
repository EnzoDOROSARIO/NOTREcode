# @maocode/plugin-manager

Plugin management as operations (golden rule 4): add, install, configure, enable, disable, update, sync and remove plugins, apply packs, and walk through onboarding — from the CLI (`mao plugins …`, `mao packs …`, `mao setup`), the web UI (Settings > Plugins, the first-run checklist), an agent tool or an MCP tool, or by editing the files. Every path writes the same files and applies them the same way, and each one says what it wrote and which plugins the new generation added, removed or changed.

It is a runtime built-in (`plugin-manager`, on by default, imported lazily) and reaches the composition root only through `PluginControl` from `@maocode/runtime`.

## Operations

| Operation              | Kind     | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plugins.list`         | query    | Every plugin, built-in, installed and hot: status (`enabled`, `disabled`, `failed`, `pending`), version, source, the operations it serves, permissions, unmet requirements (with the fix), pending setup, diagnostics. `query` filters.                                                                                                                                                                                                     |
| `plugins.permissions`  | query    | `{ id? }`: each plugin's trust tier (`in-process` or `isolated`), the permissions its manifest requests, those granted (from `plugins.lock.json`) and those missing, with a note on how to change the tier.                                                                                                                                                                                                                                 |
| `plugins.info`         | query    | One plugin: the config it runs with, its JSON Schema (forms are generated from it), what each config file says, requirements, lock entry, onboarding steps with their check results.                                                                                                                                                                                                                                                        |
| `plugins.install`      | mutation | `{ source, path?, enable? }`: a local directory, a git URL (`git+…`, `github:owner/repo`, `….git`, `#ref` for a branch, tag or commit; `path` for a subdirectory) or `npm:<spec>`. Locks it, enables it, loads it live, returns its onboarding.                                                                                                                                                                                             |
| `plugins.update`       | mutation | `{ id? }`: fetch installed plugins again from their source (a branch moves, an npm range resolves anew); new content loads live.                                                                                                                                                                                                                                                                                                            |
| `plugins.sync`         | mutation | Make the installed plugins match `plugins.lock.json`: fetch each at its locked commit or version and verify its content hash. A mismatch fails and says how to accept the new content.                                                                                                                                                                                                                                                      |
| `plugins.remove`       | mutation | `{ id, confirm: true }` (no default: destructive). Files, lock entry and settings.                                                                                                                                                                                                                                                                                                                                                          |
| `plugins.enable`       | mutation | `{ id, scope? }` (`installation` default, or `project`). Missing requirements fail with `PluginRequirementsMissing` and the command that fixes each; a plugin whose defaults are not a valid config asks to be configured first.                                                                                                                                                                                                            |
| `plugins.disable`      | mutation | `{ id, scope? }`. Refused while an enabled plugin requires it (with the `disable` to run first); the manager never disables itself.                                                                                                                                                                                                                                                                                                         |
| `plugins.configure`    | mutation | `{ id, config, scope? }`: validated against the plugin's config Schema; `PluginConfigInvalid` carries one `{ path, message }` per issue. `config: null` restores the defaults.                                                                                                                                                                                                                                                              |
| `packs.list`           | query    | Built-in packs, those saved under `<home>/packs/*.json` and those installed from elsewhere: version, contents by kind (plugins, agents, skills, triggers, MCP servers, prompts), applied, installation record, README.                                                                                                                                                                                                                      |
| `packs.preview`        | query    | `{ name \| pack \| source, plugin?, path?, scope? }`: every item with its action (`add`, `change`, `unchanged`, `remove`, `skip` + reason) and the operation applying it; a Claude Code plugin also lists what is `unmapped`. Changes nothing.                                                                                                                                                                                              |
| `packs.install`        | mutation | Same selector + `grant?`, `confirm: true`: plugins and presets in one reload, then each content item through its operation, recorded in `<home>/packs/installed/<name>.json`. A failed item undoes what the call applied.                                                                                                                                                                                                                   |
| `packs.remove`         | mutation | `{ name, confirm: true }`: newest first, removes what the pack added and restores what it changed (from the record), then deletes the record.                                                                                                                                                                                                                                                                                               |
| `packs.update`         | mutation | `{ name, pack? \| source?, confirm: true }`: reads the pack again (from where it was installed by default) and applies the diff: changed items updated, new ones added, dropped ones reverted.                                                                                                                                                                                                                                              |
| `packs.export`         | query    | The setup as a schema 2 document: enabled plugins with source, lock entry and non-default config, agents, installed skills, triggers, MCP servers (secret references only), prompts; `include` picks parts.                                                                                                                                                                                                                                 |
| `onboarding.status`    | query    | `{ plugin? }`: the harness's first step (trust), each enabled plugin's steps, then the harness's tail (default model, approvals, network sandbox, an API key, a first thread); each `done`, `todo`, `skipped` or `unavailable`, with a hint, a CLI command, the action operation (prompt choices read from `choicesFrom` queries) and `unattended` (`run`/`leave` for `mao setup --yes`). `complete` ignores skipped and unavailable steps. |
| `onboarding.skip`      | mutation | `{ plugin, id, skipped? }`: stop offering a step (or offer it again with `skipped: false`); stored in `<home>/onboarding.json`.                                                                                                                                                                                                                                                                                                             |
| `plugins.isolation`    | query    | Whether a network sandbox can take the network from isolated plugins not granted `net` (`denyNetworkWrapper` or `plugins.isolationNetwork.denyWrapper`), `allowUnenforced`, the installed plugins refused without one, and the `choices` `plugins.allowNetwork` takes.                                                                                                                                                                      |
| `plugins.allowNetwork` | mutation | `{ target }`: a refused plugin's id grants it `net` (lock file), `allowUnenforced` sets `plugins.isolationNetwork.allowUnenforced` (installation config; restart). The `harness/network-sandbox` step.                                                                                                                                                                                                                                      |
| `plugins.create`       | mutation | `{ id, description?, operation?, directory?, test?, activate?, grant? }`: scaffolds a plugin (see [Creating a plugin](#creating-a-plugin)), runs its test, and with `activate: true` installs it through `plugins.install` once the test passes.                                                                                                                                                                                            |

Every write runs only when the user asked (said in its description). With the `mcp` built-in loaded, the plugin marks every one through the exposure convention (`exposeTools`), so they are MCP tools and agent tools; `plugins.remove`, `packs.install` and `packs.remove` carry `destructive: true`. They are also in the runtime's `@default` client exposure, so the web UI and `mao` reach them over the transport.

## Creating a plugin

`plugins.create` (`mao plugins create <id> [--activate]`, an agent tool, an MCP tool) is how the system extends itself (P-7): scaffold, test, activate, then edit and `plugins.update`.

1. **Scaffold** into `<project>/.maocode/plugins/<id>/` (a subdirectory, so the plugin host, which loads only top-level `*.plugin.ts` files, does not pick it up before it is approved), else `<home>/plugin-src/<id>/`, or `directory`. A non-empty directory is refused. Files: `maocode.plugin.json` (id, name, version, `entry: src/plugin.ts`, the operation as its capability, no permissions), `package.json`, `src/contract.ts` (`defineOperation`, default `<id>.hello`), `src/impl.ts` (the behavior alone), `src/plugin.ts` (`definePlugin` wiring), `test/<id>.test.ts` (the operation through a real kernel: `layer([plugin])`), `README.md`.
2. **Link** `effect`, `@maocode/kernel`, `vitest` and `@effect/vitest` into the scaffold's `node_modules` from the maocode that created it (`import.meta.resolve`), so the test and the plugin resolve their imports wherever the directory is. A package this maocode cannot resolve (a bundled binary) is left out and the result's `links` says so.
3. **Test** with that vitest on the runtime running maocode (`Host.execPath`, an absolute path), bounded by 120 s, output tail (4000 characters) in `tests`.
4. **Activate** only when asked (`activate: true`) and only once the test passed (or `test: false` was explicit): `plugins.install` from the directory with `grant` (default `["trusted"]`: your own code runs in-process). An agent's call goes through the run's approval policy like any mutation. A failed test returns the scaffold with `activated: null` and a `next` naming the test command and the install command.

## Packs

A pack is the unit of shareable setup (Gas City packs, Claude Code plugin folders; [plans/15-inspiration.md](../../plans/15-inspiration.md) GC3, CC1, PC5). Schema 2 (`PackDocument` in `src/contracts.ts`):

```json
{
  "format": "maocode.pack",
  "schema": 2,
  "name": "team",
  "description": "Our review setup.",
  "version": "1.0.0",
  "readme": "# Team setup",
  "plugins": [{ "id": "greeter", "source": "github:me/greeter#v1", "lock": { "integrity": "sha256-…" }, "config": { "greeting": "yo" }, "grant": ["net"] }],
  "agents": [{ "id": "reviewer", "systemPrompt": "Review it.", "tools": ["fs.read"] }],
  "skills": [{ "name": "changelog", "files": { "SKILL.md": "---\ndescription: …\n---\n…" } }],
  "triggers": [
    {
      "name": "nightly digest",
      "source": { "type": "cron", "config": { "expression": "0 3 * * *" } },
      "action": { "_tag": "Invoke", "operation": "threads.list", "input": {} }
    }
  ],
  "mcpServers": [{ "name": "docs", "transport": { "_tag": "Http", "url": "https://…", "headers": { "Authorization": "secret:DOCS_TOKEN" } } }],
  "prompts": [{ "title": "Weekly review", "text": "Review what shipped this week." }]
}
```

A pack directory holds `maocode.pack.json` with `skills/<name>/SKILL.md` folders and `README.md` beside it. Schema 1 documents (`{ name, description, plugins }`, the built-in packs) are still read; a document with `format` but a `schema` this version does not know fails as a whole instead of loading as schema 1 without its contents.

| Part         | Applied through                                                                                         | Undone by `packs.remove`                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `plugins`    | the manager's install (lock entry pinned, grants checked) + enable/configure, one generation            | previous `enabled`/`config` keys restored; installed ones uninstalled                            |
| `agents`     | `plugins.builtin.agent-loop.config.agents` (validated against the agent loop's Schema), same generation | previous definition restored, or removed                                                         |
| `skills`     | `skills.add` (`<home>/skills/<name>`, pack marker)                                                      | `skills.remove`, or the previous files re-added                                                  |
| `mcpServers` | `mcp.servers.add` (credential-looking values must be `secret:ALIAS`)                                    | `mcp.servers.remove`, or the previous config re-added                                            |
| `triggers`   | `triggers.create` with id `pack.<pack>.<name>` (`triggers.update` when it exists)                       | `triggers.remove`, or the previous spec restored                                                 |
| `prompts`    | `prompts.save` (enables nothing: a pack with prompts lists `prompt-stash` in `plugins`)                 | `prompts.remove` when the revision is still the one saved; an edited prompt is kept and reported |

**Provenance.** `<home>/packs/installed/<name>.json` records, per item, what was there before (`previous`) and what was applied (a prompt's id and revision). An unchanged item that existed before is not recorded, so removing the pack leaves it. An update carries each item's pre-pack `previous`, so `remove` after `update` still restores the original.

**Claude Code plugins.** `source` may be a Claude Code plugin folder (`.claude-plugin/plugin.json`, `commands/`, `agents/`, `skills/`, `hooks/hooks.json`, `.mcp.json`), a marketplace (`.claude-plugin/marketplace.json` + `plugin`; relative, GitHub, git and npm entry sources) or a git URL holding either (`src/claude-code.ts`):

| Claude Code                                                                                                                                                         | maocode                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `commands/**/*.md`                                                                                                                                                  | prompts titled `/<name> — <description>` (and `prompt-stash` enabled); `allowed-tools`/`model` reported                                                                    |
| `agents/*.md`                                                                                                                                                       | named agents: body → `systemPrompt`; `Read/Write/Edit/Glob/Grep/Bash/Task` and `mcp__…` tools → operation ids; aliases (`sonnet`) and tools without an equivalent reported |
| `skills/<name>/`                                                                                                                                                    | skills (text files; binaries and files over 256 KiB reported)                                                                                                              |
| `.mcp.json`                                                                                                                                                         | MCP servers: `${VAR}` → `secret:VAR`, literal credentials refused and reported, `sse` reported                                                                             |
| `hooks/hooks.json` `Stop`                                                                                                                                           | a disabled trigger on `run` (`kind: agent.turn`) invoking `shell.run`                                                                                                      |
| `hooks/hooks.json` `PostToolUse` (named tools)                                                                                                                      | one disabled trigger per operation on the `operation` source invoking `shell.run`                                                                                          |
| `PreToolUse`, `UserPromptSubmit`, `SessionStart`, compaction, notification hooks, `prompt` hooks, non-standard hook files, `userConfig`, `.lsp.json`, output styles | reported in `unmapped` with the reason and what to do instead                                                                                                              |

`${CLAUDE_PLUGIN_ROOT}` expands to `<home>/packs/files/<pack>/`, where install copies the folder when a mapped part runs a file from it. Hook triggers are created disabled: they run commands without Claude Code's JSON input on stdin, so the user reviews and enables each.

CLI: `mao packs list | preview <pack> | install <pack> [--plugin] [--grant] [--yes] | remove <name> | update <name> [--from] | export <name> [--include] [--version] [--save]` (recorded in `apps/cli/artifacts/packs-*.txt`). Web: Settings > Plugins > Packs shows contents per pack, a source field, the preview (items, unmapped, warnings), Install, Update and Remove (`apps/web/artifacts/packs-{desktop,phone}-*.png`).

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
3. `capabilities.access` is what the plugin asks to do when it runs isolated: `fs.read` / `fs.write` paths (absolute, or `$data` for `<home>/plugins/<id>/data`), `process`, `net`, `secrets` (aliases) and `operations` (ids or `prefix.*` it invokes). Each becomes a grant token (`fs.read:<path>`, `fs.write:<path>`, `process`, `net`, `secret:<ALIAS>`, `operation:<id>`); see Grants below.
4. An onboarding step is an operation and a check (a prompt may take its choices from a query: `choicesFrom: { operation, input?, path }`, strings or objects' `id`; the first is the default; `unattended: 'leave'` keeps the step out of `mao setup --yes`): the check invokes a query, takes the value at `path` and is done when it equals one of `anyOf`, or (without `anyOf`) when it is present (not null, false, 0, "", [] or {}). `action` is what fixes it; `{{key}}` in its input is replaced by the answer to the prompt `key`. A step whose check operation is not loaded is `unavailable`, with a hint to enable the plugin that serves it.

## Files

| File                                         | Who writes it                     | What                                                                                                                                                                                                                                                             |
| -------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<home>/plugins.lock.json`                   | install, update, sync, remove     | Per id: the source as requested, what it resolved to (`commit`, npm `version`), `integrity` (`sha256-…` over every file path and content, `.git` and `node_modules` excluded), the manifest version and entry. Sorted, so the same plugins write the same bytes. |
| `<home>/plugins/<id>/content/<hash16>/`      | install, update, sync             | The plugin's files, immutable and content-addressed: an update is a new directory, never an overwrite.                                                                                                                                                           |
| `<home>/plugins/<id>/<id>.plugin.ts`         | install, update, sync, enable     | The shim the plugin host loads: for a `trusted` plugin it re-exports the entry from the current content directory; otherwise it exports `isolated` (content root, entry, resolved grant) and imports no plugin code. The integrity is in a comment.              |
| `<home>/plugins/<id>/data/`                  | install, enable (when granted)    | The plugin's own data directory, created when a grant names `$data`.                                                                                                                                                                                             |
| `<home>/config.json`, `.maocode/config.json` | enable, disable, configure, packs | `plugins.builtin.<id>` and `plugins.installed.<id>`: `{ enabled, config }`. A project file only while the project is trusted.                                                                                                                                    |
| `<home>/packs/installed/<name>.json`         | packs install, update, remove     | The pack's installation record: its document, source, scope and, per item, what was there before and what was applied.                                                                                                                                           |
| `<home>/packs/files/<name>/`                 | packs install, remove             | A Claude Code plugin folder copied for `${CLAUDE_PLUGIN_ROOT}` (MCP and hook commands run from it).                                                                                                                                                              |

## Grants

An installed plugin runs isolated (its own `node --permission` process, [packages/plugin-host](../../packages/plugin-host/README.md#isolation-two-trust-tiers-gap-p-1)) with exactly the tokens the user granted, unless the grant holds `trusted`, which runs it in-process with full access.

1. `plugins.install`, `plugins.enable` and `plugins.update` take `grant: [tokens]`. Loading a plugin needs every token its manifest requests; otherwise they fail with `PluginPermissionsMissing { requested, missing, hint }` before writing anything. The CLI lists the missing tokens and asks (`--yes` accepts, `--grant <token>` passes them, a pipe or `--json` fails with the flags to add); the web Install dialog lists them above **Grant and install**.
2. The grant is recorded per plugin in `plugins.lock.json` (`grant`) and carried into the generated shim, so a changed grant is a new plugin version in `plugins.history`, revertible like any other. `plugins.enable --grant` adds tokens to an installed plugin; `--grant trusted` moves it in-process.
3. An update whose new manifest requests more fails with the new tokens as `missing` and lands nothing until they are granted (`mao plugins update <id> --grant …`).
4. A lock entry written before grants existed has none: the plugin runs isolated with nothing granted until `plugins.enable <id> --grant …`. `plugins.sync` keeps each entry's grant, so a copied lockfile carries the user's decisions.

Editing those files by hand works too: `plugins.installed.<id>.enabled` decides whether `<home>/plugins/<id>` is a plugin source, `config` is what `settingsOf` returns, and `mao plugins sync` fetches whatever the lockfile lists. A running server picks a hand edit up at its next start (or the next manager operation, which re-reads both files).

## Design decisions

1. **Adopt the plugin host, build the rest.** An installed plugin is a plugin directory whose one `*.plugin.ts` file is a generated shim, so hot reload, the content-addressed history, probation and `plugins.revert` apply to installed plugins unchanged. Fetching, the lockfile and packs are built here (the bb `.bb/plugins.json` packs, Claude Code marketplaces and Gas City packs were the reference for the UX; none has a lockfile with content hashes).
2. **Packs install through the operations that own each part** (`skills.add`, `mcp.servers.add`, `triggers.create`, `prompts.save`, the manager's own plugin and config transaction), so a pack never writes another plugin's store, and every item is reversible by that plugin's own inverse. The pack engine (`src/pack-engine.ts`) only plans, records provenance and sequences.
3. **Claude Code plugins are adapted, not loaded.** Their hooks are host callbacks with a JSON protocol; maocode's equivalents are contributions (guards) or triggers (reactions). Only reactions with a matching trigger source map; everything else is reported with what to do instead, never dropped silently.
4. **Content-addressed install directories.** Node caches ES modules by URL, so an update that overwrote files in place would keep serving the old transitive modules. A new content directory gives every module of the new version a new URL; the old directory stays for an in-process revert.
5. **Files are the source of truth, and they never lie.** Every change writes the config file(s), the lockfile and shims, then calls `PluginControl.apply` (re-read both files, re-resolve the built-ins and the installed plugin sources, swap one generation make-before-break). If the generation is rejected, every file is put back: the files never describe plugins that are not serving.
6. **Requirements are checked before writing.** `requires.plugins` against what the config enables, `requires.operations` against the registry and the enabled plugins' declared capabilities. Disabling a plugin others require is refused with the commands to run first.
7. **The manager cannot disable itself** (nothing would be left to enable it); the hint names the config key for whoever really wants it off.
8. **Onboarding checks are operations.** A check that reads `plugins.info` must not evaluate onboarding again, so checks run with `CheckingOnboarding` set and `plugins.info` skips step evaluation inside them.
9. **Errors carry the recovery path.** `PluginNotFound`, `PluginRequirementsMissing` (with `missing[].fix`), `PluginConfigInvalid` (with `issues[].path`) and `PluginOperationFailed` all have a `hint`; platform, git, npm and crypto failures are normalized into `PluginOperationFailed`.
10. **One span per unit of work:** `plugin stage`, `git run` / `npm run` / `tar run`, `plugins apply` (runtime).

## Tests

`pnpm exec vitest run plugins/plugin-manager`:

1. `test/manager.test.ts` (unit, real runtime on a home inside the package so the plugin's imports resolve):
   1. installing a local directory writes the lock entry (integrity), the shim and `plugins.installed.greeter.enabled`, serves `greet.say` in the same process and in the next one; list, query and info report it;
   2. configure refuses `{ greeting: '', times: 9, extra: true }` with the three paths and a hint (and a built-in's invalid config, and a config for a plugin that takes none), applies a valid one live, completes the onboarding step, and `null` restores the defaults; a greeter whose `greeting` is required (`writeGreeter({ requiresGreeting: true })`), installed disabled, refuses `plugins.enable` with `needs a config before it can be enabled`, the `greeting` path and the `mao plugins configure` hint, then enables and serves once configured;
   3. enable/disable apply live for an installed plugin and a built-in (`inbox.list` disappears and comes back); enabling `budgets` with `usage` off fails with `enable it: mao plugins enable usage`; disabling `usage` while `budgets` is on is refused; the manager refuses to disable itself; an unknown id is `PluginNotFound`;
   4. a trusted project disables an installed plugin for itself only (another project still serves it);
   5. `plugins.sync` on a home without the plugin files refetches them with the same integrity, is idempotent, and refuses a source whose content changed (`plugins.lock.json says …`, hint `mao plugins update`);
   6. packs: the built-in ones are listed; `coding-default` is refused in a runtime without `models` (with the hint to add a source); a pack document installs, enables and configures in one reload; `packs.export` round-trips into `<home>/packs` (installed plugins with their lock entry), which `packs.list` reports applied;
   7. `onboarding.status`: the harness lead and tail around plugin steps, unavailable steps never blocking `complete`, `onboarding.skip` and its reversal (`<home>/onboarding.json`), first thread done after `threads.create`; the network-sandbox step: with a configured wrapper that does not exist an installed plugin without `net` is refused, its choices come from `plugins.isolation`, `plugins.allowNetwork` grants `net` (the plugin still serves) or sets `allowUnenforced`;
   8. every manager operation is in `tools.list` (MCP) with `plugins.remove` and `packs.install` destructive; with `mcp` disabled the manager marks nothing and the generation still loads;
   9. `plugins.remove` without `confirm` is `InvalidInput`; with it the files, lock entry and settings go and the plugin unloads.
2. `test/packs.test.ts` (unit, real runtime): export → install on a fresh home reproduces agents, skills, triggers, MCP servers (literal credentials exported as references) and prompts, the preview lists each item, a second preview is all `unchanged`, remove reverts each and deletes the record; the Claude Code fixture (`test/fixtures/claude-marketplace`) maps commands, agents, skills, MCP servers and hooks and reports ten unmapped parts, installs (folder copied, triggers disabled) and removes; a marketplace with two plugins asks which; update diffs (changed agent, added skill, dropped trigger) and remove after update restores the user's own agent; an unknown schema fails as a whole and a failing item rolls back what the install applied; real plugins from `~/.references` (joelclaw gateway, paperclip, the claude-code `privacy` mod) preview with their session hooks and host-loaded hook module reported (skipped without the checkouts).
3. `test/git.system.test.ts` (system, spawns git): install from a temp repository at `#main` with a subpath; a second home installing the same ref writes byte-identical `plugins.lock.json`; after the branch moves, `plugins.sync` reproduces the locked commit and `plugins.update` loads the new one live and locks its commit.

4. `test/create.system.test.ts` (system, spawns vitest): `plugins.create { activate: true }` writes the seven files into the project plugin directory, its test passes, it is installed (shim under `<home>/plugins`), `notes-demo.hello` answers in the same process and after a restart (fails when activation is skipped); without `activate` nothing loads and the result names `mao plugins install`; a non-empty directory is refused and left untouched.

CLI and web proofs live with those apps: `apps/cli/test/plugins.test.ts` (recorded output in `apps/cli/artifacts/plugins-*.txt`, `setup.txt`, `packs-*.txt`) and `apps/web/test/plugins.system.test.ts` (screenshots `apps/web/artifacts/plugins-{desktop,phone}-*.png`).

## Open

1. **Installed plugins resolve bare imports from where they are installed.** A plugin importing `effect` or `@maocode/kernel` finds them only when the home sits under a directory whose `node_modules` has them (tests put the home inside this package; the web test imports by file URL). Shipping plugins pre-bundled, or linking the harness's own packages into `<home>/plugins/node_modules`, would remove the constraint.
2. **npm sources are tested against a directory, not a registry.** `test/npm.system.test.ts` installs `npm:<dir>` (npm packs a directory without the registry, `tar` unpacks it, the lock records the version the pack reported, the plugin serves live); resolving a published name and its range pinning still need a registry ([plans/17-verification-debt.md](../../plans/17-verification-debt.md) P2).
3. **A hand edit of `config.json` is applied at the next start** (or the next manager call). Watching the two config files would make it live.
4. **Plugin config changes keep the plugin's version,** so a durable run pinned before a `configure` resumes with the new settings. Folding a hash of the settings into the installed plugin's version would make it a plan change.
5. **The `models` account step replaces the whole `models` config** with one account; the ai-accounts plugin is the place for a richer account flow.
6. **Pack sources from git and npm are not tested end to end.** A marketplace entry with a `github`/`git-subdir`/`npm` source goes through the same fetchers as `plugins.install` (covered by `git.system.test.ts`), but no test fetches a remote Claude Code plugin ([plans/17-verification-debt.md](../../plans/17-verification-debt.md)).
7. **Restoring a replaced MCP server restores references, not literals.** `mcp.servers.config` never reports a credential-looking literal, so a server a pack replaced comes back with `secret:<KEY>` in place of its literal values (the preview says so).
8. **Hook triggers run without Claude Code's stdin JSON** and are created disabled; a `PreToolUse`-style guard needs a maocode plugin contribution.
