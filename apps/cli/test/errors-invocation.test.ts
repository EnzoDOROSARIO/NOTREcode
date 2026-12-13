import { assert, it } from '@effect/vitest'
import { OperationFailed } from '@notrecode/kernel/errors'
import { Effect, Schema } from 'effect'
import { cliErrors } from '../src/errors.ts'
import { builtinOperations } from '../src/exposed/builtin-operations.gen.ts'

it('clears owners between invocations', () => {
  const error = Effect.runSync(Effect.flip(Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String, name: Schema.String }))({})))
  cliErrors.printWith({ owners: cliErrors.ownersOf(builtinOperations) })
  cliErrors.armInvocation({ verbose: false })
  const failure = cliErrors.renderError(new OperationFailed({ operationId: 'agent.tools', error }))
  assert.notInclude(failure.hint, 'agent-loop')
})
