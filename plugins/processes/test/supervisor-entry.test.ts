import { assert, describe, it } from '@effect/vitest'
import { supervisorEntry } from '../src/supervisor/entry.ts'

const node = '/n/node'
const daemonFile = '/x/apps/cli/../plugins/processes/src/supervisor/daemon.ts'

describe('the supervisor entry, from what the running build offers', () => {
  it('runs the TypeScript daemon through `node` when it sits beside the plugin', () => {
    assert.deepStrictEqual(supervisorEntry({ daemonExists: true, daemonFile, execPath: node, script: '/x/apps/cli/src/main.ts' }), {
      command: node,
      args: [daemonFile],
    })
  })

  it('re-enters a compiled binary (`$bunfs`) as `__supervisor`', () => {
    assert.deepStrictEqual(supervisorEntry({ daemonExists: false, daemonFile, execPath: node, script: '/$bunfs/root/notre' }), {
      command: node,
      args: ['__supervisor'],
    })
  })

  it('re-enters the Node bundle with its own script and `__supervisor`', () => {
    assert.deepStrictEqual(supervisorEntry({ daemonExists: false, daemonFile, execPath: node, script: '/x/dist/notre.mjs' }), {
      command: node,
      args: ['/x/dist/notre.mjs', '__supervisor'],
    })
  })

  it('refuses a build that neither ships the daemon nor re-enters its own entry', () => {
    assert.isUndefined(supervisorEntry({ daemonExists: false, daemonFile, execPath: node, script: '/x/start.ts' }))
    assert.isUndefined(supervisorEntry({ daemonExists: false, daemonFile, execPath: node, script: undefined }))
  })
})
