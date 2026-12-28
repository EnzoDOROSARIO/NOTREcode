import { assert, describe, it } from '@effect/vitest'
import { defaultAgentCatalog } from '../src/settings-contracts.ts'

/**
 * The default agent's catalog reaches every MCP server's tools and the `mcp.servers.*` operations, so an agent can add and
 * manage a server itself (asking first where the call starts a program: `packages/runtime-contracts/src/mcp-server-asks.ts`). The approvals stay
 * out of reach of nothing this list names: they stay as they were.
 */
describe('the default agent catalog', () => {
  it('leaves the MCP server operations in reach: no exclusion names them', () => {
    assert.notInclude(defaultAgentCatalog, '!mcp.servers.*')
    assert.include(defaultAgentCatalog, 'mcp.*')
  })
})
