import { assert, describe, it } from '@effect/vitest'
import { QueueConfRules } from '../conf.ts'

/** How a landq.conf host is reached. The planted fault: `ssh=local` handed to ssh or scp as a host name. */
describe('landq.conf host transport', () => {
  it('runs a script over ssh, or in this shell for ssh=local', () => {
    const options = ['-n', '-o', 'BatchMode=yes']
    assert.deepStrictEqual(QueueConfRules.shell({ ssh: 'm1', script: 'true', options }), ['ssh', ['-n', '-o', 'BatchMode=yes', 'm1', 'true']])
    assert.deepStrictEqual(QueueConfRules.shell({ ssh: 'local', script: 'true', options }), ['bash', ['-c', 'true']])
  })

  it('names a file for scp with its host, or as a plain path for ssh=local', () => {
    assert.strictEqual(QueueConfRules.place('m1', '/l/tests.log'), 'm1:/l/tests.log')
    assert.strictEqual(QueueConfRules.place('local', '/l/tests.log'), '/l/tests.log')
  })
})
