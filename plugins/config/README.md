# @maocode/config

Settings as operations (golden rules 2 and 5): a registry of every setting with its Schema, default, description and
scopes; where each effective value comes from; what differs from the defaults; validated writes; and a versioned,
shareable export that never carries a secret. The CLI (`mao config …`), the web Settings › General tab, agents and MCP
call the same `config.*` operations.

![Settings › General on a desktop](../../apps/web/artifacts/config-desktop-01-general.png)

| Phone: Modified filter, a refused value                    | Phone: import preview                                            |
| ---------------------------------------------------------- | ---------------------------------------------------------------- |
| ![](../../apps/web/artifacts/config-phone-02-modified.png) | ![](../../apps/web/artifacts/config-phone-03-import-preview.png) |

Recorded CLI session: [`apps/cli/artifacts/config-session.txt`](../../apps/cli/artifacts/config-session.txt).

## Operations

| Operation                                                                            | Kind         | What                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------ | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.schema` `{ plugin?, key? }`                                                  | query        | Every plugin's settings: key, description, JSON Schema, default (or `hasDefault: false` when the plugin computes it), scopes, `live`/`restart`, `secret`, the env variable that overrides it.                                                                                                                                                                                                                    |
| `config.get` `{ key?, plugin?, project?, thread? }`                                  | query        | Effective values with `source` (`default`, `installation`, `project`, `thread`, `env`), every layer that sets it (with its file and whether it loads), `modified`, and a `note` when a merge rule decided (stricter approval, concatenated directories, a project config replacing a plugin config whole, an untrusted project, an env override).                                                                |
| `config.set` / `config.unset` `{ key, value?, scope?, thread? }`                     | mutation     | Writes one key at `installation` (default), `project` or `thread`. The whole resulting file is validated first (file Schema with unknown keys rejected, project-only restrictions, known built-in ids, the built-in's own config Schema); nothing is written when it fails. Returns the previous value, the new effective value and `restartRequired`. `unset` removes the key and every object it leaves empty. |
| `config.diff` `{ plugins?, thread? }`                                                | query        | Every setting a file or the environment sets, grouped by plugin, with value, default and source.                                                                                                                                                                                                                                                                                                                 |
| `config.search` `{ query, modified?, limit? }`                                       | query        | Every word must match the key, plugin or description (case and accents ignored, key matches rank first); `@modified` in the query or `modified: true` keeps non-defaults.                                                                                                                                                                                                                                        |
| `config.export` `{ plugins?, keys?, scopes?, includePlugins?, project? }`            | query        | `{ document, share, bytes, redacted }`: the versioned document below, plus a `mao1.` share string when it fits `config.shareMaxBytes`.                                                                                                                                                                                                                                                                           |
| `config.import` `{ document \| share, plugins?, mode?, apply?, confirm?, project? }` | mutation     | Without `apply`: a preview (the changes, unknown plugins with install hints, secrets this side cannot resolve) and nothing written. `apply: true` needs `confirm: true` (no default). `merge` (default) keeps local settings the document does not name; `replace` unsets them within the selected plugins and scopes.                                                                                           |
| `config.write` `{ document, scope?, dryRun? }`                                       | mutation     | Replaces a whole scope file after validating it (the `mao config edit` flow); reports the keys that changed.                                                                                                                                                                                                                                                                                                     |
| `config.location` `{ scope? }`                                                       | query        | Where a scope is stored and its raw document.                                                                                                                                                                                                                                                                                                                                                                    |
| `config.changes`                                                                     | subscription | Every write this process makes, as it is made; the web view reloads on it.                                                                                                                                                                                                                                                                                                                                       |

### Keys and scopes

1. Runtime settings keep their file path: `server.port`, `approvals.mode`, `trust.default`, `plugins.load`, … (`plugin: "runtime"`).
2. Each built-in gets `<id>.enabled` (`plugins.builtin.<id>.enabled`) and one key per top-level field of its config Schema: `runs.pollIntervalMillis` is `plugins.builtin.runs.config.pollIntervalMillis`. `BuiltinPlugin.configSchema` (runtime) carries the Schema; a field's `description`/`default` annotations win over the registry's notes for built-ins that predate it.
3. Scopes mirror `mergeConfig`: installation-only keys (identity, storage, server, secrets, trust, fleet, federation) refuse `project`; `approvals.mode` also takes `thread`; built-in keys take installation and project.
4. Every runtime and built-in key applies `restart`: a running `mao serve` or web app reads it at boot, a one-shot `mao` command sees it at once. `config.shareMaxBytes` (this plugin's own, read per export) applies `live`. Thread values are read per call by whoever asks `config.get { thread }`.

### The export document

```json
{
  "format": "maocode.config",
  "version": 1,
  "exportedAt": "2026-11-24T09:35:00.099Z",
  "selection": { "plugins": null, "keys": null },
  "settings": [{ "key": "server.port", "scope": "installation", "value": 8080 }],
  "plugins": { "builtin": [{ "id": "tracing", "enabled": true, "enabledByDefault": false }], "directories": [], "installed": null },
  "secrets": ["CLI_TOKEN"]
}
```

1. `settings` holds what the installation and project files set (thread values stay local). Credentials are config values only as `secret:ALIAS` references (Schema-enforced); `secrets` lists the aliases the importer must provide (`MAOCODE_SECRET_<ALIAS>`). As a backstop, a string that looks like a credential (provider key prefixes, JWTs, long opaque strings, or any non-reference under a `token`/`secret`/`password`/`apiKey` field) is replaced by `secret:REDACTED_<FIELD>` and listed in `redacted`.
2. `plugins.installed` is `plugins.list`'s output when the plugin manager serves it (installed plugins, lockfile entries, enabled state); the importer lists ids it does not have, with `mao plugins install <id>`.
3. The share string is `mao1.` + base64url(gzip(JSON)), compressed with the web platform's `CompressionStream`, so the same code runs on Node, Bun, workerd and in the browser. An unknown `version` is refused with the upgrade hint.

## Storage (golden rule 6)

`ConfigStore` is a `Context.Service` with `read(target)`, `write(target, document)` and `location(target)` over raw JSON documents (`target`: installation, a project, a thread); the registry validates, so a store never needs a Schema. Shipped: `ConfigStores.file` (default: `<home>/config.json`, `<project>/.maocode/config.json`, `<dataDir>/config/threads/<thread>.json`, written through a temporary file and a rename) and `ConfigStores.memory` (tests, previews, hosts without a file system). `configPlugin({ builtins, store })` takes any `Layer<ConfigStore>`: a SQLite table (`effect/sql`, one row per target) or a Durable Object's `storage` (one key per target) implements the same three calls.

## Wiring

`withConfigBuiltin(list, { enabledByDefault })` (`@maocode/config/builtin`) appends the `config` built-in; its registry covers every entry in `list` and itself. The CLI adds it as the `config` capability (`apps/cli/src/profile.ts`), the web dev app always (`apps/web/src/server/profile.ts`, with `config.*` in its `server.expose`). The plugin module is imported only when the entry is enabled, and the registry and service are built on the first `config.*` call, so a boot that never touches configuration pays for neither.

## Design decisions

1. **Build, after dshfiles' settings shell.** Port: the provenance labels (`Modified · <source>`, `Default`, `computed by the plugin` where dshfiles says "Source unknown"), the VS Code `@modified` filter, a bar on modified rows with Reset, `applies: live | restart`, search over key and description where every word must match. Not ported: schemastery and React; contracts are Effect Schema and the view is Foldkit. Beyond it: per-project and per-thread scopes with the runtime's real merge rules, env provenance, a diff operation, and export/import with a preview.
2. **One resolver, the runtime's rules.** `resolveSetting` re-states `mergeConfig` per key (override, stricter, concat, builtin-config) instead of merging whole files, so it can name the layer that won and explain the rule in `note`; the tests pin each rule against the runtime's documented behavior.
3. **Validation is the boot's.** A write decodes the resulting file exactly as boot would (unknown keys, project-only keys, unknown built-ins, the built-in's Schema), so `config.set` can never produce a file the next boot rejects.
4. **Import is two steps.** The preview is the default and writes nothing; `apply` needs an explicit `confirm` (no default) and the CLI asks once (or `--yes`), the web view only offers Apply after a preview.

## Tests

`pnpm exec vitest run plugins/config` (unit):

1. Registry: runtime keys with defaults, scopes and JSON Schemas; built-in switches and fields with their file paths; secret settings; annotation defaults and a `live` setting.
2. Provenance: default, installation (with its file), project, an untrusted project (listed, not loaded, with the `mao trust` note), `MAOCODE_TRUST_ALL` as the env layer; merge rules: stricter approval with the overruled layer named, concatenated directories, a project's empty plugin config shadowing the installation's, a thread layer.
3. Writes: validated before writing (range, type: file unchanged), project scope refused for installation keys, unknown key with a suggestion, unset prunes empty objects; the same service over the in-memory store.
4. Diff grouped by plugin, `diff { plugins }`, search by words and `@modified`.
5. Export/import round trip: secrets as references (`secrets: ["CLI_TOKEN"]`), the share string decoded, the preview writes nothing and names the missing secret, `apply` without `confirm` refused, apply then re-export equal; per-plugin export, `replace` unsetting only the selected plugin's keys, an unknown plugin with its install hint, a newer `version` and a garbled share string refused; credential redaction; `config.write` dry run, unknown and project-only keys refused.
6. In a runtime (`local` with `withConfigBuiltin(builtinPlugins)`): the operations through the kernel, the env layer read from the runtime's provider, a `config.changes` subscriber seeing a write, `invokeEncoded('config.diff')`.

Also: `apps/cli/test/config.test.ts` (recorded session), `apps/web/test/config.system.test.ts` (desktop and phone, screenshots above).

## Open

1. **The runtime still reads its two files directly at boot** (`loadInstallation` / `loadConfig`); moving them onto `ConfigStore` is what lets a Durable Object or SQLite store also drive boot. Only the file store is shipped; SQLite and Durable Object stores are the same three calls.
2. **Nothing applies live yet except this plugin's own setting.** Built-in configs are decoded at boot into base plugins; a live apply needs the runtime to rebuild a built-in and `kernel.reload` it (make-before-break). `config.changes` is the seam a live-capable plugin subscribes to.
3. **Thread-scoped values have no consumer yet**: `approvals.mode` per thread is stored and resolved, but the approvals plugin still reads `approvals.setMode` state, not `config.get { thread }`.
4. **Built-in field descriptions** for the CLI capability built-ins live in `builtinFieldNotes` (registry) because their Schemas carry them as comments; annotating those Schemas (`description`, `default`) would retire the table.
5. **The web form edits one key at a time**; nested objects and arrays use a JSON field (validated on change). The `secret` settings show their references; no secret value ever reaches the page.
