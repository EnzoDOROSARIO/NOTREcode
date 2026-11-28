import { assert, it } from '@effect/vitest'
import { defaultWorkerId, parseWorkerId } from '../worker.ts'

it('defaults to the CachyOS worker and refuses a name the fleet cannot enroll', () => {
  assert.equal(parseWorkerId(undefined), defaultWorkerId)
  assert.equal(parseWorkerId('   '), defaultWorkerId)
  assert.equal(parseWorkerId(' m1-perso '), 'm1-perso')
  assert.equal(parseWorkerId('worker_2'), 'worker_2')
  assert.isUndefined(parseWorkerId('m1 perso'))
  assert.isUndefined(parseWorkerId('-m1-perso'))
})
