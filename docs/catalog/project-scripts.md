---
readme: plugins/project-scripts/README.md
---

Run a project's scripts (Dev, Test, Storybook) from the thread header: the ▶ menu lists what the project declares, marks the ones running and stops them, and a run is one supervised process in the thread's workspace, so a second press keeps one dev server. The same three operations, `projectScripts.list`, `projectScripts.run` and `projectScripts.stop`, serve the palette, the CLI, MCP and agents.

## Use cases

1. **Start the dev server**: press ▶ in a thread's top bar and pick Dev server; its preview opens beside the thread.
2. **From the palette or a terminal**: type `run` in the palette for Run Dev server, or `notre scripts run dev`; `notre scripts stop dev` stops it and `notre processes logs script:dev` reads its output.
3. **Share them with the repository**: set `project-scripts.scripts` in the project's settings; only a trusted project's scripts load.
