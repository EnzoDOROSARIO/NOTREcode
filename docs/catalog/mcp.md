---
readme: plugins/mcp/README.md
screenshots: apps/web/artifacts/desktop-palette-tools-01-rows.png, apps/web/artifacts/desktop-palette-tools-02-table-result.png, apps/web/artifacts/phone-palette-tools-01-rows.png
recordings: apps/cli/artifacts/generated-command.txt, apps/cli/artifacts/generated-help.txt
---

One declaration exposes an operation everywhere: as an agent tool, an MCP tool on the built-in MCP server, a generated `mao` command and a web palette action. It also mounts outside MCP servers as operations.

## Use cases

1. **Use maocode from Claude Code or Codex**: `mao mcp serve` publishes every exposed operation as an MCP tool, so another harness can create threads, start runs or search memory.
2. **Give your agents an outside MCP server**: `mao mcp servers add` mounts a server; its tools become `mcp.<server>.<tool>` operations that guards, budgets and approvals apply to.
3. **Script anything**: every exposed operation is a generated CLI command with flags from its schema (`mao <group> <verb> --help`).

## Key settings

1. `mcp.connectTimeoutSeconds`: how long to wait for an outside MCP server to answer its handshake before marking it unavailable.
