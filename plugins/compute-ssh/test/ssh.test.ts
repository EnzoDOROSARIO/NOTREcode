import { assert, describe, it } from '@effect/vitest'
import { Shell } from '@maocode/compute/shell'
import { SshScripts } from '../src/index.ts'

describe('compute-ssh scripts', () => {
  it('reads the token from stdin into the environment and quotes every word of the worker command', () => {
    const script = SshScripts.start({ home: "/srv/it's here", command: ['mao', 'worker', 'join', 'ws://h:1'], flags: ['--labels', 'a;rm -rf /'] })
    assert.include(script, `cd '/srv/it'"'"'s here' || exit 1`)
    assert.include(script, 'IFS= read -r MAOCODE_ENROLLMENT_TOKEN || exit 1')
    assert.include(script, `exec 'mao' 'worker' 'join' 'ws://h:1' '--labels' 'a;rm -rf /'`)
    assert.notInclude(script, 'MAOCODE_ENROLLMENT_TOKEN=')
  })

  it('stops the worker by its pid file and removes only the machine directory', () => {
    assert.strictEqual(
      SshScripts.stop('/srv/m1'),
      `if [ -f '/srv/m1/worker.pid' ]; then read -r pid < '/srv/m1/worker.pid'; kill "$pid" 2>/dev/null; fi\n/bin/rm -rf '/srv/m1'`,
    )
    assert.strictEqual(Shell.quote(''), "''")
  })
})
