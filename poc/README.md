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
| iroh-carrier       | PoC, pending `plugins/carrier-iroh`      |

The deleted PoCs stay readable in history (`jj file show -r <revision> poc/<name>/...`).

`interop` (JSON Schema contract manifest, a Python plugin over stdio, a Python HTTP client) remains a PoC until the cross-language plugin host becomes a package.

`iroh-carrier` (I1 of the help-link plan) measures whether `@number0/iroh` can carry sessions: it proves the binding loads under Node and Bun, the endpoint id is our own Ed25519 installation key, and two endpoints echo 1 MiB over loopback with no relay. It stays a PoC until the carrier plugin (`plugins/carrier-iroh`) lands; its README holds the numbers, the binary-size delta and the limits (no cross-NAT run yet).
