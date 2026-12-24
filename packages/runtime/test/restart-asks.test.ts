import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { RestartAsks } from '../src/restart-asks.ts'

/** 2026-12-24: a restart the server made itself read `human local`, so nobody could say afterwards who had asked. */
describe('who asked for a restart', () => {
  it('names a service, an agent with its thread, and a person with the channel they used', () => {
    const base = { scope: {}, correlationId: 'test' }
    assert.strictEqual(RestartAsks.byInvocation({ ...base, participant: { id: 'automatic-updater', kind: 'service' } }), 'service automatic-updater')
    assert.strictEqual(
      RestartAsks.byInvocation({
        ...base,
        scope: { thread: 't-1' },
        participant: { id: 'claude-code', kind: 'agent', onBehalfOf: { id: 'local', kind: 'human' } },
      }),
      'agent claude-code, for human local, thread t-1',
    )
    assert.strictEqual(RestartAsks.byInvocation({ ...base, participant: { id: 'local', kind: 'human' }, channel: 'web' }), 'human local from web')
  })

  it('never names a person for a caller nobody named', () => {
    assert.strictEqual(
      RestartAsks.byInvocation({ scope: {}, correlationId: 'local', participant: { id: 'local', kind: 'human' } }),
      'an unknown caller (recorded as human local, no channel)',
    )
  })

  it.effect('adds one line to the server log, whatever the reason holds, and keeps what was there', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-restart-asks-' })
      const log = path.join(home, 'logs', 'serve.log')
      yield* fs.makeDirectory(path.dirname(log), { recursive: true })
      yield* fs.writeFileString(log, 'before\n')
      yield* RestartAsks.record({ home, ask: { by: 'service automatic-updater', reason: 'the checkout\nmoved to a8b5ed16' }, pid: 7, build: '4c95fab2' })
      const [before, asked = '', ...rest] = (yield* fs.readFileString(log)).split('\n')
      assert.strictEqual(before, 'before')
      assert.match(asked, /^restart asked \d\d:\d\d:\d\d by service automatic-updater, because the checkout moved to a8b5ed16 · replaces pid 7 on 4c95fab2$/u)
      assert.deepStrictEqual(rest, [''])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
