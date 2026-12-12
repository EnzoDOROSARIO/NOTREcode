import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect } from 'effect'
import { defaultWorkerId } from '../src/cli/worker.ts'

/**
 * A worker joined without `--id` used to get `worker-05d91aef`, and the owner's refused join then told him to run
 * `notre fleet enroll --worker-id worker-05d91aef`: an id no person recognises. The default is the machine's name.
 */
describe('notre worker join default id', () => {
  it('is the first label of the hostname, lower-cased and kept to id characters', () => {
    assert.strictEqual(defaultWorkerId('m1-perso.local'), 'm1-perso')
    assert.strictEqual(defaultWorkerId('cachyos-x8664-alex'), 'cachyos-x8664-alex')
    assert.strictEqual(defaultWorkerId("Alex's MacBook Pro"), 'alex-s-macbook-pro')
  })

  it('falls back to a random id when the host has no usable name', () => {
    assert.match(defaultWorkerId(undefined), /^worker-[0-9a-f]{8}$/u)
    assert.match(defaultWorkerId('.'), /^worker-[0-9a-f]{8}$/u)
  })

  it.effect('reads this machine through Host', () =>
    Effect.gen(function* () {
      const name = yield* (yield* Host).hostname
      assert.isString(name)
      assert.notMatch(defaultWorkerId(name), /^worker-/u)
    }),
  )
})
