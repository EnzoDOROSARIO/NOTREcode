import { assert, describe, it } from '@effect/vitest'
import { defaultWorkerId, parseRemoteWorkers, parseWorkerId } from '../worker.ts'

it('defaults to the CachyOS worker and refuses a name the fleet cannot enroll', () => {
  assert.equal(parseWorkerId(undefined), defaultWorkerId)
  assert.equal(parseWorkerId('   '), defaultWorkerId)
  assert.equal(parseWorkerId(' m1-perso '), 'm1-perso')
  assert.equal(parseWorkerId('worker_2'), 'worker_2')
  assert.isUndefined(parseWorkerId('m1 perso'))
  assert.isUndefined(parseWorkerId('-m1-perso'))
})

describe('the workers a run fans out to', () => {
  it('keeps the one-worker variables working, target included', () => {
    assert.deepEqual(parseRemoteWorkers({ workers: '', worker: 'm1', ssh: 'm1-perso' }), {
      _tag: 'Workers',
      workers: [{ workerId: 'm1', sshTarget: 'm1-perso' }],
    })
    assert.deepEqual(parseRemoteWorkers({ workers: undefined, worker: undefined, ssh: undefined }), {
      _tag: 'Workers',
      workers: [{ workerId: defaultWorkerId, sshTarget: 'astahmer@cachyos-x8664-alex' }],
    })
  })

  it('reads several workers from name=ssh-target pairs, in order', () => {
    assert.deepEqual(
      parseRemoteWorkers({
        workers: ' cachyos=astahmer@cachyos-x8664-alex , m1=m1-perso,pi=raspberrypi@raspberrypi ',
        worker: 'ignored',
        ssh: 'ignored',
      }),
      {
        _tag: 'Workers',
        workers: [
          { workerId: 'cachyos', sshTarget: 'astahmer@cachyos-x8664-alex' },
          { workerId: 'm1', sshTarget: 'm1-perso' },
          { workerId: 'pi', sshTarget: 'raspberrypi@raspberrypi' },
        ],
      },
    )
  })

  it('refuses a pair without a target, a repeated name and an unusable name', () => {
    const noTarget = parseRemoteWorkers({ workers: 'm1', worker: '', ssh: '' })
    assert.equal(noTarget._tag, 'Invalid')
    assert.include(noTarget._tag === 'Invalid' ? noTarget.message : '', 'names no ssh target')

    const repeated = parseRemoteWorkers({ workers: 'm1=m1-perso,m1=m1-perso', worker: '', ssh: '' })
    assert.equal(repeated._tag, 'Invalid')
    assert.include(repeated._tag === 'Invalid' ? repeated.message : '', 'names "m1" twice')

    const unusable = parseRemoteWorkers({ workers: ' m1=m1-perso,m1 perso=x', worker: '', ssh: '' })
    assert.equal(unusable._tag, 'Invalid')
    assert.include(unusable._tag === 'Invalid' ? unusable.message : '', 'unusable worker')
  })
})
