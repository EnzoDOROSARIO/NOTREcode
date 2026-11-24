# @maocode/runtime-contracts

The runtime's leaf contracts: what a plugin needs from the runtime without depending on `@maocode/runtime`, which
loads every built-in plugin and so sits above them in the workspace graph. Depends only on `@maocode/kernel` and
`effect`. `@maocode/runtime` re-exports every module, so existing imports keep working.

| Entry              | What                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `./approvals`      | `ApprovalMode` (`ask`, `auto-edit`, `full-auto`, `full-access`) and `ApprovalModes.isFullAccess`.                |
| `./config-resolve` | The `config.resolve` operation contract and `resolveSetting`, a plugin's read of one setting through the kernel. |
| `./secrets`        | The `Secrets` service (`secret:ALIAS` references) and `layerEnvSecrets`.                                         |
| `./settings`       | `runtimeSettings`: how a running runtime applies each runtime key (`live`, `reconnect`, `restart`).              |

A plugin below the runtime (`@maocode/mcp`, `@maocode/agent-loop`) imports these entries; it reads runtime state by
invoking operations (`config.resolve`, `approvals.getMode`), never through `RuntimeConfig`. `pnpm run lint:cycles`
fails if a package the runtime loads depends on `@maocode/runtime` again.

## Not built

Nothing else moves here until a plugin below the runtime needs it: the config file schemas still import plugin option
Schemas (compute, federation), so they stay in `@maocode/runtime`.

## Tests

`pnpm exec vitest run packages/runtime-contracts`: approval modes, secret resolution and its recovery message, and
`resolveSetting` on a bare kernel, a valid value and an invalid one.
