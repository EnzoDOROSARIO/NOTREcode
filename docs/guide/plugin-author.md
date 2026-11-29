# Write a plugin

Everything in maocode is a plugin on the same public API you use here: the agent loop, storage, the CLI's commands, the
MCP server. This guide builds `hello`, a plugin with one query, one write and one destructive write, and takes it
through every step a real plugin needs. Every code block below is a file of [`hello-plugin/`](hello-plugin/), and
[`hello-plugin/test/hello.test.ts`](hello-plugin/test/hello.test.ts) and
[`docs/test/hello-plugin.system.test.ts`](../test/hello-plugin.system.test.ts) build and run exactly those files, so
this page cannot drift from working code.

| Step                                                   | You write                              | maocode gives you                                       |
| ------------------------------------------------------ | -------------------------------------- | ------------------------------------------------------- |
| [1. Manifest](#1-manifest)                             | `maocode.plugin.json`                  | install, enable, configure, revert, onboarding          |
| [2. Contracts](#2-contracts)                           | `defineOperation` with Effect Schemas  | typed calls, JSON Schema, validation on every channel   |
| [3. Implementation](#3-implementation)                 | `definePlugin` + `contribute(op).impl` | hot reload, explain, guards and decorators from others  |
| [4. Exposure and rendering](#4-exposure-and-rendering) | one `exposeTools` entry per operation  | agent tool, MCP tool, `mao` command, web palette action |
| [5. Configuration](#5-configuration)                   | a config Schema                        | `mao plugins configure`, forms, validation, export      |
| [6. Permissions and grants](#6-permissions-and-grants) | `capabilities.access`                  | an isolated `node --permission` child with exactly that |
| [7. Tests](#7-tests)                                   | `runConformance` + behaviour tests     | the checks every built-in passes                        |
| [8. Run it](#8-run-it)                                 | nothing                                | `mao hello greet Ada`, MCP, the SDK                     |
| [9. Package and share](#9-package-and-share)           | a git repo, npm package or pack        | lockfile with content hashes, packs                     |

Read [PRINCIPLES.md](../../PRINCIPLES.md) once: the rules below follow from it.

## 1. Manifest

`maocode.plugin.json` says what the plugin is. The Schema is `PluginManifest` in
[`packages/runtime/src/manifest.ts`](../../packages/runtime/src/manifest.ts); the plugin manager reads it on install
([plugins/plugin-manager/README.md](../../plugins/plugin-manager/README.md#manifest)).

<!-- include: hello-plugin/maocode.plugin.json -->

1. `id` is lower-case and becomes the first segment of every operation (`hello.*`) and the `mao hello …` command group.
   A third-party plugin generates commands only under its own group.
2. `entry` is the module whose default export is the plugin; `config` names the export holding its config Schema.
3. `capabilities.operations` lists what it serves; `requires.plugins` and `requires.operations` what it needs (the manager refuses to enable it without them, with the command that fixes each), and `requires.maocode` pins the plugin API it is written against (`pluginApiVersion`). A dependency may pin a range (`{ "id": "hello-dependency", "version": "^1.2" }`), and `requires.resources` asks for binaries on the `PATH`, environment variables and `memoryMb`; one `PluginRequirementsMissing` reports every unmet item with its `fix` before anything is written. Ranges are an npm subset (`1.2.3`, `1.2`, `^1.2`, `~1.2`, `>=1 <2`, `^1 || ^2`), no hyphen ranges. `placement` (`local` default) is recorded and shown; a non-local one runs locally with a diagnostic until a loader exists.
4. `onboarding` (not needed here) adds guided setup steps: see the greeter example in the manager's README.

The `package.json` beside it holds nothing maocode-specific: maocode, Effect and the kernel are peers the installation
provides.

<!-- include: hello-plugin/package.json -->

## 2. Contracts

Business logic is an operation. A contract is data: an id, a kind (`query`, `mutation`, `stream`, `subscription`), a
description and Effect Schemas for input, output and error, so it serializes across processes, machines and languages.

<!-- include: hello-plugin/src/contracts.ts -->

The rules every contract follows (each is a conformance check, see [step 7](#7-tests)):

1. **The description is the documentation.** Agents choose tools by it; `mao --help`, MCP and the
   [operations reference](../reference/operations.md) print it.
2. **A write says when it runs.** A mutation's description ends with "Runs only when the user asked." so an agent
   never calls it unasked.
3. **A destructive operation takes an explicit opt-in** with no default: `confirm: Schema.Literal(true)`. `mao` sets it
   with `--yes` (or asks on a terminal), MCP clients show a warning.
4. **Every error carries a `hint`**: what to change or run next. `NotMet` names the command that fixes it.
5. **Schemas serialize.** Use `Struct`, `Literals`, `Array`, `Date`, `Uint8Array`…; a bare `Schema.declare` has no JSON
   form and fails at the transport.

## 3. Implementation

A plugin is `definePlugin({ id, version, operations, setup })`. `setup` runs once per generation in its own scope and
returns contributions: `impl` here, and `admit`, `prepare`, `around`, `finalize`, `observe` to guard, rewrite, wrap,
transform or watch any operation, yours or another plugin's ([kernel README](../../packages/kernel/README.md#phases)).

<!-- include: hello-plugin/src/plugin.ts -->

1. **Keep per-generation state inside `setup`.** A hot reload builds the next generation, swaps it in and closes the
   old one (make-before-break): anything acquired with `Scope` closes with it, a module-level registry would not.
2. **Never import another plugin's implementation.** Call its operations through the kernel (`invoke(op, input)`), so
   whoever replaced or guarded them is honoured.
3. **No `node:*` imports.** Use Effect's `FileSystem`, `Path`, `ChildProcess`, `HttpClient`; the entry point provides
   them, so the plugin runs on Node, Bun, workerd and in an isolated child.
4. Work that spawns, fetches or runs long leaves one span per unit (`Effect.withSpan('<subject> <verb>')`).

## 4. Exposure and rendering

`exposeTools` is the one declaration that puts an operation on every channel (golden rule 3): an agent tool, an MCP
tool on the built-in server, a generated `mao` command with flags from its Schema and completions, and a web palette
action. An operation you keep local still gets classified, with the reason:
`{ _tag: 'Internal', operation, reason }`.

Each `Tool` entry may carry ([plugins/mcp/README.md](../../plugins/mcp/README.md#exposure-entries-render-cli-complete)):

1. `destructive: true` — marks it for every channel; the CLI asks before running it.
2. `render` — how the CLI, the TUI and the palette print the result: `{ _tag: 'Text', lines: ['{text}'] }` templates
   with formats (`{met|join:, }`), or a `Table`.
3. `cli` — the command's spelling: `positional: ['name']` makes it `mao hello greet Ada` instead of `--name Ada`.

## 4b. User interface: panels and slots

A plugin adds UI as data, next to its operations, and ships the code in its own `ui/` folder. The web app needs no
change: it lists the declarations (`ui.contributions`), loads each body the first time it is shown (through the
`ui.module` operation, so it also works over the relay) and draws it. The worked example is
[`hello-panel/`](hello-panel/) (proved by [docs/test/hello-panel.test.ts](../test/hello-panel.test.ts) and, in a real
browser, [apps/web/test/workbench.system.test.ts](../../apps/web/test/workbench.system.test.ts)):

```ts
export default definePlugin({
  id: 'scratchpad',
  version: '1.0.0',
  setup: Effect.gen(function* () {
    const path = yield* Path.Path
    const root = path.resolve(yield* path.fromFileUrl(new URL('..', import.meta.url)))
    return [
      yield* serveUiFolder({ plugin: 'scratchpad', root }), // `ui.module` serves <root>/ui/** for this plugin
      contributeUi({
        plugin: 'scratchpad',
        entries: [
          {
            _tag: 'PanelKind',
            plugin: 'scratchpad',
            id: 'scratchpad.note',
            title: 'Scratchpad',
            icon: 'panel',
            source: { _tag: 'Module', path: 'ui/note.js' },
          },
          { _tag: 'SlotItem', plugin: 'scratchpad', slot: 'statusbar.items', id: 'scratchpad.status', source: { _tag: 'Module', path: 'ui/status.js' } },
        ],
      }),
    ]
  }),
})
```

1. **A panel kind** is a dockable view. The user opens it from any group's menu ("New Scratchpad"), as many times as
   they like; each instance keeps its own State, saved with the layout and checked against your `State` Schema when it
   is restored. `multiple: false` makes it a singleton.
2. **A slot item** goes into a named place the shell draws: `thread.header.actions`, `thread.composer.accessories`,
   `timeline.card:<tool>` (under a tool row of that tool), `sidebar.sections`, `statusbar.items`, `settings.sections`
   (one Settings tab per item, titled by `title`) and `palette.actions`. Order items with `before` / `after` / `rank`.
3. **The body** (`ui/note.js`) is a prebuilt ES module whose default export receives the plugin UI API (`Schema`,
   `Effect`, `defineView`, `defineMessageUnion`, `hosted`, `invoke(operationId, input)`) and returns
   `api.hosted({ State, Message, Input, init, update, render })`. It uses the page's Effect and Foldkit, so it bundles
   neither. Style with the design tokens as CSS variables (`var(--mao-color-fg)`, `var(--mao-font-mono)`).
   To load data, the API also carries Foldkit's `Command` and `Mount`: `init` may return `[state, commands]` instead of
   a State, and those Commands run once, when a fresh instance is first drawn (a restored one keeps its saved State);
   for work on every mount, put `h.OnMount(MyMount())` in your view. A Command calls the kernel with `api.invoke`:

   ```js
   const Load = api.Command.define('LoadPresets', {
     messages: [Message.Loaded],
     execute: api.Effect.map(api.invoke('docklayout.presets.list', {}), out => Message.Loaded({ count: out.presets.length })),
   })
   // … api.hosted({ …, init: () => [{ count: null }, [Load()]], update: (_state, message) => ({ model: { count: message.count } }) })
   ```

   **A body can draw with Effect UI instead** (the plugin UI API v2). Declare the version on the entry —
   `source: { _tag: 'Module', path: 'ui/note.js', version: 2 }` — and the default export receives `api.version === 2`
   plus the namespaces it draws with, `api.ui` (`@effect/ui`: `Component`, `Command`, `UiSchema`) and `api.html`
   (`@effect/ui/html`: `Html`), and `api.params`, the tag of the slot item's input or the panel's params as text
   (`{ threadId, callId }`), which a Command reads with `api.params.useSync(params => …)`. Return
   `{ component, events }` — an Effect UI component and its events schema — and the page mounts it as an island, one per
   panel instance or slot item; an event of `{ _tag: 'OpenPanel', kind, params }` opens a panel,
   which is how the page's own islands move the user between panels. A page without Effect UI has no `api.version`, so a
   module that supports both hosts asks first and returns `api.hosted({...})` there:

   ```js
   export default api =>
     api.version === 2
       ? { component: Note(api), events: NoteEvents(api) }
       : api.hosted({ /* … the v1 body above … */ })
   ```

4. **An isolated plugin** cannot run code in the page: it ships a `Frame` (`{ _tag: 'Frame', path: 'ui/settings.html' }`),
   a sandboxed iframe that reaches the kernel only through `postMessage` (`mao.invoke` → `mao.result`; it gets its input
   as `mao.init`, and may ask for it again with `mao.ready`), for the operations its plugin serves plus the cross-plugin
   reads its manifest declares it calls (`capabilities.access.operations`).
5. **A frame gets the app's tokens.** It cannot read the page's stylesheet, so `mao.init` also carries
   `theme: { scheme: 'light' | 'dark', tokens: { '--mao-color-fg': '#171717', … } }`: every `--mao-*` variable of the
   styling contract ([apps/web README](../../apps/web/README.md#styling-a-plugin-view)) as it resolves in the page right
   now. When the user's scheme flips, the page sends `{ type: 'mao.theme', theme }` with the new values. Set them on your
   root and write your CSS against the variables, with fallbacks so the page still draws on its own:

   ```js
   addEventListener('message', ({ data }) => {
     if (data?.type !== 'mao.init' && data?.type !== 'mao.theme') return
     for (const [name, value] of Object.entries(data.theme.tokens)) document.documentElement.style.setProperty(name, value)
     document.documentElement.style.colorScheme = data.theme.scheme
   })
   ```

   ```css
   body {
     font-family: var(--mao-font-sans, system-ui);
     color: var(--mao-color-fg, CanvasText);
     background: transparent;
   }
   button {
     border-radius: var(--mao-radius-md, 8px);
     border: 1px solid var(--mao-color-border-strong, GrayText);
   }
   ```

   The members settings tab (`plugins/members/ui/settings.html`) is the worked example.

6. **First-party plugins ship `Module` bodies**, not frames: a frame still cannot use the page's primitives (its
   buttons, dialogs, fonts loaded by the page), only its tokens. Frames are for code the user has not trusted.

Try it in the dev app: `MAOCODE_WEB_PLUGINS=docs/guide/hello-panel/src/plugin.ts pnpm --filter @maocode/web run dev`
(`MAOCODE_WEB_ENABLE=members` also turns on a built-in that is off by default).

## 5. Configuration

The `configSchema` export (named by the manifest's `config`) is validated by `plugins.configure`, published as JSON
Schema (forms in the web UI are generated from it) and exported with the rest of the setup. The plugin reads it in
`setup` through `PluginControl.settingsOf('<id>')`; a configure applies a new generation, so the setup reads the new
value. `Effect.serviceOption` keeps the plugin usable in a bare kernel (a test) with its defaults.

```sh
mao plugins configure hello '{"greeting":"Hi"}'
mao plugins info hello        # the config it runs with and where each value came from
```

## 6. Permissions and grants

An installed plugin runs **isolated** unless the user grants it `trusted`: one `node --permission` child per
generation, with exactly the access its manifest requests and the user granted
([plugin-host isolation](../../packages/plugin-host/README.md#isolation-two-trust-tiers-gap-p-1)). `hello` needs
nothing, so it runs with an empty grant. A plugin that does more asks for it in `capabilities.access`:

```json
{
  "capabilities": {
    "permissions": ["net"],
    "access": { "fs": { "read": ["$data"], "write": ["$data"] }, "secrets": ["GITHUB"], "operations": ["threads.list"] }
  }
}
```

Each entry becomes a grant token (`fs.read:<path>`, `net`, `secret:GITHUB`, `operation:threads.list`).
`mao plugins install` lists the missing tokens and asks; `--grant <token>` passes them, `--grant trusted` runs the
plugin in-process. The grant is part of the plugin's recorded version, so `plugins.revert` restores the previous one
([plugin-manager grants](../../plugins/plugin-manager/README.md#grants)). Credentials are always references
(`secret:ALIAS`), resolved host-side.

## 7. Tests

`@maocode/conformance` runs the checks every built-in plugin runs ([packages/conformance](../../packages/conformance/README.md)):
contracts serialize, writes say when they run, destructive operations take an opt-in, errors carry hints, every
operation is classified, the plugin loads with only its declared requirements, it survives unload and load twice,
it imports no Node built-in, and — given its directory and grant — it runs isolated. Behaviour tests use
`@effect/vitest` against the real kernel, no mocks.

<!-- include: hello-plugin/test/hello.test.ts -->

The system test installs the plugin the way a user does — `plugins.install` from its directory through the real
runtime, isolated, then calls and configures it — and runs the `isolated-grants` check:

<!-- include: ../test/hello-plugin.system.test.ts -->

## 8. Run it

While developing, install the directory; the manager copies it into a content-addressed directory, locks its hash and
loads it live. Re-run `mao plugins update hello` after an edit (or keep a `*.plugin.ts` file under
`~/.maocode/plugins/` for hot reload on save).

```sh
mao plugins install ./hello-plugin
mao hello greet Ada                  # Hello Ada         (the render spec)
mao hello greet Ada --shout --json   # {"text":"HELLO ADA!"}
mao hello meet Ada
mao hello forget Ada                 # asks first: destructive (--yes in scripts)
mao tools                            # hello.* among the tools agents and MCP clients see
```

The same operations are MCP tools (`mao mcp serve`), palette actions in the web UI and calls in the SDK. Type them in
your own project with `pnpm run sdk:gen --home ~/.maocode --only 'hello.*' --augment --out src/maocode-operations.ts`
([packages/sdk](../../packages/sdk/README.md#typed-access-to-every-exposed-operation-pnpm-run-sdkgen)).

## 9. Package and share

`plugins.install` takes a directory, a git URL (`github:me/maocode-plugin-hello#v1`, any `….git`, with `path` for a
subdirectory) or `npm:<spec>`. `plugins.lock.json` records what it resolved to and a `sha256` over every file, so
`mao plugins sync` reproduces the same plugins elsewhere and refuses changed content.

A **pack** shares a whole setup in one step — plugins (with config and grant), agents, skills, triggers, MCP servers and
prompts — and `packs.remove` undoes exactly what it applied ([plugin-manager packs](../../plugins/plugin-manager/README.md#packs)):

```json
{
  "format": "maocode.pack",
  "schema": 2,
  "name": "hello-pack",
  "description": "Hello, preconfigured.",
  "plugins": [{ "id": "hello", "source": "github:me/maocode-plugin-hello#v1", "config": { "greeting": "Hi" } }]
}
```

```sh
mao packs preview ./hello-pack       # every item and what it would do; changes nothing
mao packs install ./hello-pack --yes
```

## Checklist

1. Every operation has a description; writes end with "Runs only when the user asked."; destructive ones take
   `confirm: true`; every error has a `hint`.
2. Every operation is a `Tool` or an `Internal` with its reason; tools that print something have a `render`.
3. State lives in `setup`; no `node:*` imports; one span per unit of I/O.
4. `runConformance` passes, behaviour tests run against the real kernel, CLI output or screenshots are kept as evidence
   (golden rule 9).
5. Options have a Schema and sensible defaults; anything that spends tokens, money or machine time on its own is off by
   default.
