# Proofs of concept

The PoCs proved each major `MUST` before the build. All of them except `interop` are now packages, and their tests moved with them:

| PoC                | Now                                      |
| ------------------ | ---------------------------------------- |
| kernel composition | `packages/kernel`                        |
| hmr                | `packages/plugin-host`                   |
| durability         | `plugins/runs`                           |
| multiplayer        | `plugins/threads` + `packages/transport` |
| federation         | `plugins/federation`                     |
| distributed        | `plugins/fleet`                          |
| startup            | `apps/cli`                               |
| deploy-cloudflare  | `deploy/`                                |
| observability      | `plugins/observability`                  |
| web-hmr            | `apps/web`                               |

The deleted PoCs stay readable in history (`jj file show -r <revision> poc/<name>/...`).

`interop` (JSON Schema contract manifest, a Python plugin over stdio, a Python HTTP client) remains a PoC until the cross-language plugin host becomes a package.
