import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { dropChannelDeliver, DropFailure, dropTargets } from '@notrecode/drop/contracts'
import { makeTailscalePlugin } from '@notrecode/tailscale'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { fakeTailscale } from './fake-tailscale.ts'

/**
 * Taildrop as a drop channel: tailscale wraps `drop.targets` with `tailscale file cp --targets` and implements
 * `drop.channel.deliver` for `taildrop`. The kernel here carries only the two drop operations this plugin binds to, with
 * drop's own contracts, so the test proves the wiring without the drop store; drop's side is `plugins/drop/test/channel.test.ts`.
 */
const fixture = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fs.readFileString(yield* path.fromFileUrl(new URL(`./fixtures/${name}`, import.meta.url)))
  })

/** drop's two seams, answering no targets of their own: what tailscale appends is all a test sees. */
const dropSeams = definePlugin({
  id: 'drop-seams',
  version: '1.0.0',
  operations: [dropTargets, dropChannelDeliver],
  setup: Effect.succeed([contribute(dropTargets).impl({ name: 'empty', strength: 'default', run: () => Effect.succeed({ targets: [] }) })]),
})

const kernelOf = (binary: string) => makeKernel([dropSeams, makeTailscalePlugin({ binary, timeoutSeconds: 5 })])

const id = 'drp_0123456789abcdef'

describe('tailscale › Taildrop', () => {
  it.live('drop.targets lists `tailscale file cp --targets` hosts as channel `taildrop`', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* fakeTailscale({ fileTargets: yield* fixture('file-targets.txt') })
        const kernel = yield* kernelOf(fake.binary)
        const answer = yield* kernel.invoke(dropTargets, {})
        assert.deepStrictEqual(
          answer.targets.map(candidate => [candidate.target, candidate.label, candidate.online, candidate.secretCapable]),
          [
            [{ kind: 'channel', channel: 'taildrop', address: 'box-b' }, 'box-b · Taildrop', true, false],
            [{ kind: 'channel', channel: 'taildrop', address: 'studio-pc' }, 'studio-pc · Taildrop', false, false],
            [{ kind: 'channel', channel: 'taildrop', address: 'phone-a' }, 'phone-a · Taildrop', true, false],
          ],
        )
        const missing = yield* kernelOf('/nonexistent/tailscale')
        assert.deepStrictEqual((yield* missing.invoke(dropTargets, {})).targets, [], 'an unavailable tailscale adds nothing')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a file send pipes the bytes on stdin with `--name`', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* fakeTailscale()
        const kernel = yield* kernelOf(fake.binary)
        yield* kernel.invoke(dropChannelDeliver, {
          channel: 'taildrop',
          address: 'box-b',
          id,
          payload: { kind: 'file', base64: Base64.encode(new TextEncoder().encode('release notes v2')), name: 'notes.txt' },
        })
        assert.deepStrictEqual(yield* fake.calls, [['file', 'cp', '--name', 'notes.txt', '-', 'box-b:']])
        assert.strictEqual(yield* fake.stdin, 'release notes v2')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a text send becomes `note-<id>.txt`', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* fakeTailscale()
        const kernel = yield* kernelOf(fake.binary)
        yield* kernel.invoke(dropChannelDeliver, { channel: 'taildrop', address: 'box-b', id, payload: { kind: 'text', text: 'meet at 9' } })
        assert.deepStrictEqual(yield* fake.calls, [['file', 'cp', '--name', `note-${id}.txt`, '-', 'box-b:']])
        assert.strictEqual(yield* fake.stdin, 'meet at 9')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a non-zero exit fails `storage` with the stderr tail (≤ 400 chars)', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const stderr = `${'x'.repeat(600)} box-b is not a valid target`
        const fake = yield* fakeTailscale({ failOn: { match: 'cp', exitCode: 1, stderr } })
        const kernel = yield* kernelOf(fake.binary)
        const failure = yield* Effect.flip(
          kernel.invoke(dropChannelDeliver, { channel: 'taildrop', address: 'box-b', id, payload: { kind: 'text', text: 'hi' } }),
        )
        const decoded = Schema.decodeUnknownOption(DropFailure)(failure)
        if (decoded._tag === 'None') return yield* Effect.die(`expected a DropFailure, got ${String(failure)}`)
        assert.strictEqual(decoded.value.reason, 'storage')
        assert.include(decoded.value.message, 'box-b is not a valid target')
        assert.isAtMost(decoded.value.message.length, 400 + 80)
        assert.notInclude(decoded.value.message, 'x'.repeat(401))
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
