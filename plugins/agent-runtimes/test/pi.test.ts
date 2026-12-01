import { assert, it } from '@effect/vitest'
import { builtinProtocols } from '../src/protocols.ts'

it('resolves the pi protocol from the runtime registry', () => {
  assert.include(
    builtinProtocols.map(protocol => protocol.id),
    'pi',
  )
})
