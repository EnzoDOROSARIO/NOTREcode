import { assert, describe, it } from '@effect/vitest'
import { NoVaults } from '../no-vaults.ts'

describe('the stand-ins for the password managers of this machine', () => {
  it('stay out of reach of a vitest a test starts, and answer only a run that asks for them by name', () => {
    const { folder, pathFor } = NoVaults
    assert.strictEqual(pathFor({ PATH: '/usr/bin' }), `${folder}:/usr/bin`)
    assert.strictEqual(pathFor({ PATH: `${folder}:/usr/bin` }), `${folder}:/usr/bin`)
    assert.strictEqual(pathFor({ PATH: `/fake:${folder}:/usr/bin` }), `${folder}:/fake:${folder}:/usr/bin`)
    assert.strictEqual(pathFor({}), folder)
    assert.strictEqual(pathFor({ PATH: '/usr/bin', NOTRECODE_PASS_LIVE: '1' }), '/usr/bin')
  })
})
