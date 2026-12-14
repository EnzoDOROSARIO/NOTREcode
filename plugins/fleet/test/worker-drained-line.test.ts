import { assert, describe, it } from '@effect/vitest'
import { drainedLine } from '../src/worker-main.ts'

/**
 * A drain ends a worker's session on purpose. On a fleet machine that is an operator taking it out (the line names the
 * token that brings it back); on the one-shot worker `tooling/test-remote/bootstrap.ts` starts for a run, the drain is
 * simply how the run stops, and telling the reader to enroll it again sent people looking for host state that never
 * existed (2026-12-14).
 */

describe('the line a drained worker prints', () => {
  it('a fleet worker stays down until a person enrolls it, and the line says how', () => {
    const line = drainedLine({ workerId: 'm1', url: 'ws://127.0.0.1:7340', oneShot: false })
    assert.include(line, 'fleet worker m1: drained at ws://127.0.0.1:7340, so it stays down')
    assert.include(line, 'notre fleet enroll --worker-id m1')
  })

  it('a one-shot worker says its run ended, and never tells anyone to enroll it again', () => {
    const line = drainedLine({ workerId: 'm1', url: 'ws://127.0.0.1:58753', oneShot: true })
    assert.include(line, 'ending this one-shot worker')
    assert.notInclude(line, 'fresh enrollment token')
    assert.notInclude(line, 'notre fleet enroll')
  })
})
