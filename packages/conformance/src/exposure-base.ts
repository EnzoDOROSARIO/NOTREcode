import { contribute, definePlugin } from '@notrecode/kernel'
import { toolsExposed } from '@notrecode/mcp/contracts'
import { Effect } from 'effect'

/** A base implementation of `tools.exposed`, so a plugin's own `exposeTools` marks load and read without the MCP plugin. */
export const exposureBase = definePlugin({
  id: 'conformance-exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})
