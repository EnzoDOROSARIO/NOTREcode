import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option } from 'effect'
import { denyNetworkProfile, denyNetworkWrapper } from '../src/index.ts'

describe('denyNetworkWrapper', () => {
  it.effect('a platform without a known network sandbox has no wrapper', () =>
    Effect.gen(function* () {
      assert.isTrue(Option.isNone(yield* denyNetworkWrapper('win32')))
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('macOS runs the child under sandbox-exec with the deny-network profile, when sandbox-exec exists', () =>
    Effect.gen(function* () {
      const present = yield* (yield* FileSystem.FileSystem).exists('/usr/bin/sandbox-exec')
      const wrapper = yield* denyNetworkWrapper('darwin')
      if (!present) return assert.isTrue(Option.isNone(wrapper), 'a missing sandbox-exec is no wrapper, never a PATH lookup')
      assert.deepStrictEqual(Option.getOrThrow(wrapper), ['/usr/bin/sandbox-exec', '-p', denyNetworkProfile])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('Linux uses an absolute unshare with new user and network namespaces, or nothing', () =>
    Effect.gen(function* () {
      const wrapper = yield* denyNetworkWrapper('linux')
      if (Option.isNone(wrapper)) return
      const [binary, ...flags] = wrapper.value
      assert.match(binary ?? '', /^\/.*\/unshare$/u)
      assert.deepStrictEqual(flags, ['--user', '--map-root-user', '--net'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
