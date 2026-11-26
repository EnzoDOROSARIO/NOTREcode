import { assert, describe, it } from '@effect/vitest'
import { GenerationRejected, generationRejectedMessage, resolutionError } from '@maocode/kernel'
import { cliErrors } from '../src/errors.ts'

/**
 * `mao status`, `mao threads list` and `mao runs show` all boot the plugin set, so a rejected generation reaches them
 * before any command runs. The promise of the hint ("Fix each listed resolution error, each carries its own hint") is
 * only kept if the list is printed.
 */
describe('a rejected plugin generation', () => {
  const errors = [
    resolutionError({ operationId: 'agent.run', kind: 'UnknownOperation', involved: [], message: 'contributions target unknown operation agent.run' }),
    resolutionError({ operationId: 'agents.list', kind: 'UnknownOperation', involved: [], message: 'contributions target unknown operation agents.list' }),
  ]
  const rejected = new GenerationRejected({
    message: generationRejectedMessage(errors),
    errors,
    hint: 'Fix each listed resolution error (each carries its own hint); the previous generation stays live until then.',
  })

  it('prints every resolution error and its own recovery path, not just the tag', () => {
    const failure = cliErrors.renderError(rejected)
    assert.strictEqual(failure.code, 'not_applied')
    assert.include(failure.message, 'agent.run')
    assert.include(failure.message, 'agents.list')
    assert.include(failure.message, 'UnknownOperation')
    assert.include(failure.hint, 'Enable the plugin that defines agent.run')
    assert.include(failure.hint, 'Enable the plugin that defines agents.list')
  })

  it('carries a message on the error itself, so a log line or Cause.pretty names the cause too', () => {
    assert.isAbove(rejected.message.length, 0)
    assert.include(rejected.message, 'UnknownOperation')
  })
})
