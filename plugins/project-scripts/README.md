# @notrecode/project-scripts

A project's run actions (Dev, Test, Storybook), as t3code's project scripts: the thread header's ▶ menu, the palette rows
`Run Dev server`, the CLI (`notre scripts list`, `notre scripts run dev`, `notre scripts stop dev`), MCP tools and agents reach
the same three operations. A run is a `processes.start` named `script:<id>` in the thread's workspace, so pressing Dev
twice keeps one dev server, its output is in `notre processes logs script:dev`, and it survives a harness restart.

## Operations

| Operation             | Kind     | What it answers                                                           |
| --------------------- | -------- | ------------------------------------------------------------------------- |
| `projectScripts.list` | query    | the scripts the project declares, each with the process name its run uses |
| `projectScripts.run`  | mutation | starts one in a thread's workspace, or returns the one already running    |
| `projectScripts.stop` | mutation | stops one, keeping its log                                                |

## Settings

`plugins.builtin.project-scripts.config.scripts`: up to twenty `{ id, name, command, previewUrl? }`. Set them for the
installation, or for one project in its `.notrecode/` settings (`notre config set --project`): a project's list replaces the
installation's, and only a trusted project's loads, so a cloned repository cannot run anything on its own. A script with a
`previewUrl` opens the thread's preview on it once it runs.

Left for later ([plans/31-deferred.md](../../plans/31-deferred.md)): a key per script, running a script when a workspace
is created, and one list per project on a server that serves several.
