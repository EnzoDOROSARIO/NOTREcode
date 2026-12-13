import { assert, it } from '@effect/vitest'
import { piProtocolId } from '@notrecode/agent-runtime-contracts/ids'
import { piRuntime } from '../src/index.ts'
import { builtinProtocols } from '../src/protocols.ts'

it('resolves the pi protocol from the runtime registry', () => {
  assert.include(
    builtinProtocols.map(protocol => protocol.id),
    'pi',
  )
})

it('builds the pi runtime on the protocol the registry resolves', () => {
  // A profile names this runtime's agent id, and the protocol it resolves is the built-in one registration added.
  assert.strictEqual(piRuntime().id, 'agent-runtimes-pi')
  assert.strictEqual(piRuntime({ model: 'anthropic/claude-sonnet-5' }).id, 'agent-runtimes-pi')
  assert.include(
    builtinProtocols.map(protocol => protocol.id),
    piProtocolId,
  )
})
