import { assert, describe, layer } from '@effect/vitest'
import { denyNetworkWrapper } from '@notrecode/host'
import { Effect, Option } from 'effect'
import { emptyGrant, isolatedWorkspace, loopbackServer, prefixRuns } from './isolation.ts'
import { expectTag, platform } from './workspace.ts'

/**
 * What a Linux box needs for this proof to mean anything: `unshare --user --map-root-user --net` creates the user and
 * network namespaces, which needs unprivileged user namespaces. A box that forbids them is reported here, never skipped.
 */
const sysctls = [
  'sysctl kernel.unprivileged_userns_clone=1 (where that sysctl exists)',
  'sysctl user.max_user_namespaces > 0',
  'sysctl kernel.apparmor_restrict_unprivileged_userns=0 on Ubuntu 23.10+ (AppArmor restricts unprivileged user namespaces by default)',
].join(', and ')

/**
 * The network-deny prefix this machine resolves, once it is proven to run: `unshare` exists on every Linux box and still
 * dies where user namespaces are restricted, so a test that claims what the namespace refuses probes it first and fails
 * with the sysctl to change when it cannot run.
 */
const runningPrefix = Effect.gen(function* () {
  const prefix = yield* denyNetworkWrapper('linux')
  const runs = Option.isSome(prefix) && (yield* prefixRuns(prefix.value))
  if (!runs)
    return yield* Effect.die(
      new Error(`unshare --user --map-root-user --net does not run on this Linux box, so its network denial cannot be proven: check ${sysctls}`),
    )

  return Option.getOrThrow(prefix)
})

describe.skipIf(globalThis.process.platform !== 'linux')('an isolated plugin under a Linux network namespace', () => {
  layer(platform, { excludeTestServices: true, timeout: '20 seconds' })(it => {
    it.effect(
      'a plugin not granted net reaches no listener: unshare wraps the child and the connect is unreachable',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const prefix = yield* runningPrefix
            // The wrapper is the namespace one, never a stand-in: only it can take the network away on this platform.
            assert.match(prefix[0] ?? '', /\/unshare$/u)
            assert.deepStrictEqual(prefix.slice(1), ['--user', '--map-root-user', '--net'])
            const port = yield* loopbackServer
            // The default network settings, so the host resolves and probes the wrapper the way it does for a real plugin:
            // a host that kept the child unwrapped answers `Kept` here rather than passing this test.
            const { kernel, host } = yield* isolatedWorkspace({ id: 'linux-offline', grant: emptyGrant })
            yield* expectTag(yield* host.reload, 'Reloaded')
            assert.match(String(yield* kernel.invokeEncoded('linux-offline.connect', { port })), /^failed: ENETUNREACH$/u)
          }),
        ),
      // Its own child, one Node boot with the kernel and Effect, plus the wrapper probe.
      20_000,
    )

    it.effect(
      'a plugin granted net connects to the same port, so the refusal above is the namespace and not a dead server',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* runningPrefix
            const port = yield* loopbackServer
            const { kernel, host } = yield* isolatedWorkspace({ id: 'linux-online', grant: { ...emptyGrant, net: true } })
            yield* expectTag(yield* host.reload, 'Reloaded')
            assert.strictEqual(yield* kernel.invokeEncoded('linux-online.connect', { port }), 'connected')
          }),
        ),
      // Its own child, one Node boot with the kernel and Effect, plus the wrapper probe.
      20_000,
    )
  })
})
