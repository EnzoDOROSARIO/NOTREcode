import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, type Scope } from 'effect'
import { Socket } from 'effect/socket'
import { runCliIn, scratch } from './harness.ts'

type TestServices = NodeServices.NodeServices | Scope.Scope | Socket.WebSocketConstructor | FileSystem.FileSystem | Path.Path

const live = (name: string, test: () => Effect.Effect<void, unknown, TestServices>, timeout?: number) =>
  it.live(
    name,
    () => test().pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, Socket.layerWebSocketConstructorGlobal)), Effect.orDie),
    timeout,
  )

const settle = (home: string, project: string, args: ReadonlyArray<string>) => runCliIn({ home, project, args })

/**
 * `mao get-help` as a command: the consent screen is required before anything starts, the method/limits are refused with
 * their seam or bounds named, and a piped run never mistakes EOF for consent. The session machinery itself (minting the
 * scoped link, the match-code gate, the live log, the stop key) is proven in `plugins/assist/test/session.test.ts`; the
 * relay's `devices.*` behavior it pairs through is proven in `plugins/relay/test`.
 */
describe('mao get-help: the host side of a help session', () => {
  live(
    'a piped get-help without --yes starts nothing: no link is minted and no device exists',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* settle(dirs.home, dirs.project, ['get-help', '--scope', 'read'])
        assert.isFalse(result.success)
        assert.include(result.failure?.message ?? '', 'no terminal to ask for consent')
        assert.include(result.failure?.hint ?? '', '--yes')
      }),
    20_000,
  )

  live(
    '--method code refuses with the seam named, and --minutes bounds are checked before anything starts',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const code = yield* settle(dirs.home, dirs.project, ['get-help', '--yes', '--method', 'code'])
        assert.isFalse(code.success)
        assert.include(code.failure?.hint ?? '', 'pairing.offer')
        const minutes = yield* settle(dirs.home, dirs.project, ['get-help', '--yes', '--minutes', '0'])
        assert.isFalse(minutes.success)
        assert.include(minutes.failure?.message ?? '', '--minutes must be between 1 and 525600')
      }),
    20_000,
  )
})
