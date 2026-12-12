---
readme: plugins/agent-toolkit/README.md
---

See everything the agent of a thread can use: the tools it is offered as the model sees them, with where each comes from and whether it may write, and the plugins, MCP servers, skills, memory and instruction files behind them. On by default: it only reads.

## Use cases

1. **Why did the agent not call a tool?** Open the Agent toolkit on that thread (palette: Open Agent toolkit) and filter by the tool's name: a missing row means the thread's agent is not offered it, and `on search` means it is reached through `tools_search` first.
2. **Which tools can change something?** The Tools table marks each `read-only` or `may write`, with the plugin that owns it, so a person sees what an approval guards.
3. **From a terminal or a script**: `notre toolkit describe --thread-id <id>` prints the Tools table; `--json` adds the plugins, skills, MCP servers, memory and the next turn's instruction files.

## Key settings

1. None of its own: what it lists follows the thread's agent and preset (`notre agents list`), the plugins that are on (`notre plugins list`) and the MCP servers configured (`notre mcp list`).
