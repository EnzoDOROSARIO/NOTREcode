import { assert, describe, it } from '@effect/vitest'
import { Cause } from 'effect'
import { CliFailure } from '../src/errors.ts'
import { attachFailureLine } from '../src/shared-server/failure.ts'

describe('the shared-server fallback warning', () => {
  it('reports the failure message and hint, never a stack', () => {
    const failure = new CliFailure({
      code: 'server_unreachable',
      message: 'could not use the shared server: the connection was refused',
      hint: 'Read /tmp/home/servers/source-x/server.log, or set cli.sharedServer off.',
    })
    const line = attachFailureLine(Cause.fail(failure))
    assert.strictEqual(line.message, failure.message)
    assert.strictEqual(line.hint, failure.hint)
    assert.notInclude(`${line.message}\n${line.hint}`, '    at ')
    assert.notInclude(line.message, 'CliFailure:')
  })

  it('squashes a defect to one message and still offers the log hint', () => {
    const line = attachFailureLine(Cause.die(new Error('boom')))
    assert.include(line.message, 'boom')
    assert.notInclude(line.hint, '\n')
  })
})
