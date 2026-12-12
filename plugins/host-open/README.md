# @notrecode/host-open

Open a thread's workspace folder in an editor installed on the machine notrecode runs on: the top bar's split button
(Open · ⌄), the palette rows `Open in Zed`/`Open in VS Code`, the CLI (`notre host editors`, `notre host open <thread>
<editor>`), MCP tools and the web palette all reach the same two operations.

Ported from t3code's `OpenInPicker.tsx`, `editor.ts` and `externalLauncher.ts` (MIT): the editor table as data, the three
launch styles, detection by walking `PATH` (plus the macOS app bundles a Finder-launched server's `PATH` misses) and a
detached launch. Left for later: remote `vscode://`/`zed://` links, brand icons, WSL and the D-Bus graphical-session
probe ([plans/31-deferred.md](../../plans/31-deferred.md)).

## Operations

| Operation      | Kind     | What it answers                                                                                         |
| -------------- | -------- | ------------------------------------------------------------------------------------------------------- |
| `host.editors` | query    | the editors this machine has, and the preferred one (the last open, or `editor` in config)              |
| `host.open`    | mutation | opens the thread's workspace folder (or one file and line) in one of them, by default the preferred one |

`host.open` resolves the folder server-side from the thread (`workspace.root`: its JJ workspace, else its project) and
confines a `path` to it, like `fs.reveal`. A window opens on the server's screen, so only the installation's own user may
run it; a page served to another machine draws no picker at all.

A file an answer links to (`[add](src/add.ts:42)`) and a changed file's ⋯ in Review open in the preferred editor too:
the plugin declares a `PathOpener` and a `file` menu entry, both running `page.hostopen.path { thread, path, line? }`,
a `host.open` with no editor named.

## Settings

`plugins.builtin.host-open.config`: `editor` (the preferred editor, when the last open is not the answer),
`applicationsDirs` (macOS bundles), `cacheMillis` (detection cache, default 60 000) and `launchTimeoutMillis` (default
3 000: a command still running is an editor that opened, as JetBrains launchers block until their window closes).
