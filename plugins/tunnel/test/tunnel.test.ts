import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { makeTunnelPlugin, TunnelFailed, tunnelStart, tunnelStatus, tunnelStop } from '@notrecode/tunnel'
import { tunnelBuiltin } from '@notrecode/tunnel/builtin'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'

/**
 * The tunnel against fake `tailscale` and `cloudflared` programs on disk: `/bin/sh` scripts that print what the real
 * ones print and then wait, so the plugin spawns, reads and kills real children and nothing reaches the internet. Every
 * call appends its argv to `calls.log`; a fake that is killed appends `stopped`.
 */

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

/** `tailscale status --json` of a connected machine whose tailnet allows Funnel; `funnelAllowed: false` drops the attribute. */
const tailnetStatus = (funnelAllowed: boolean) =>
  JSON.stringify({ BackendState: 'Running', Self: { CapMap: funnelAllowed ? { funnel: null, https: null } : { https: null } } })

const fakeProgram = (options: {
  readonly dir: string
  readonly name: string
  readonly prints: string
  readonly serveStatus?: string
  readonly funnelAllowed?: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const log = path.join(options.dir, 'calls.log')
    const binary = path.join(options.dir, options.name)
    yield* fs.writeFileString(
      binary,
      [
        '#!/bin/sh',
        `printf '%s %s\\n' ${quote(options.name)} "$*" >> ${quote(log)}`,
        `if [ "$*" = 'status --json' ]; then printf '%s\\n' ${quote(tailnetStatus(options.funnelAllowed ?? true))}; exit 0; fi`,
        `if [ "$1 $2" = 'serve status' ]; then printf '%s\\n' ${quote(options.serveStatus ?? '{}')}; exit 0; fi`,
        `trap 'kill $waiting 2>/dev/null; printf "%s stopped\\n" ${quote(options.name)} >> ${quote(log)}; exit 0' TERM INT`,
        `printf '%b\\n' ${quote(options.prints)} >&2`,
        'sleep 600 & waiting=$!',
        'wait $waiting',
        '',
      ].join('\n'),
    )
    yield* fs.chmod(binary, 0o755)

    return binary
  })

const funnelReady = 'Available on the internet:\\n\\nhttps://box-a.tail0000.ts.net:8443/\\n|-- proxy http://127.0.0.1:7340\\n\\nPress Ctrl+C to exit.'
const funnelOff = 'Funnel is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         https://login.tailscale.com/f/funnel?node=nFAKE00CNTRL'
const cloudflaredReady = 'INF |  https://quiet-river-fake.trycloudflare.com  |'

/** `runtime.info` as far as the tunnel reads it: the bound server and the enabled built-ins. */
const runtimeInfo = defineOperation({
  id: 'runtime.info',
  kind: 'query',
  description: 'fixture',
  input: Schema.Struct({}),
  output: Schema.Struct({ server: Schema.NullOr(Schema.Struct({ url: Schema.String })), plugins: Schema.Struct({ builtin: Schema.Array(Schema.String) }) }),
})

/** web-auth's one public-origin answer, with no `publicUrl` set: the tunnel decorates it while it runs. */
const webPublicOrigin = defineOperation({
  id: 'web.publicOrigin',
  kind: 'query',
  description: 'fixture',
  input: Schema.Struct({}),
  output: Schema.Struct({ origin: Schema.NullOr(Schema.String) }),
})

const runtimeFixture = (options: { readonly serving: boolean; readonly signIn: boolean }) =>
  definePlugin({
    id: 'runtime-fixture',
    version: '1.0.0',
    operations: [runtimeInfo, webPublicOrigin],
    setup: Effect.succeed([
      contribute(webPublicOrigin).impl({ name: 'fixture', run: () => Effect.succeed({ origin: null }) }),
      contribute(runtimeInfo).impl({
        name: 'fixture',
        run: () =>
          Effect.succeed({
            server: options.serving ? { url: 'http://127.0.0.1:7340' } : null,
            plugins: { builtin: options.signIn ? ['web-app', 'web-auth', 'tunnel'] : ['web-app', 'tunnel'] },
          }),
      }),
    ]),
  })

const scene = (options: {
  readonly tailscale?: string
  readonly cloudflared?: string
  readonly serving?: boolean
  readonly signIn?: boolean
  readonly funnelAllowed?: boolean
  readonly provider?: 'auto' | 'tailscale-funnel' | 'cloudflared'
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-tunnel-' })
    const missing = path.join(dir, 'missing')
    const tailscaleBinary =
      options.tailscale === undefined
        ? missing
        : yield* fakeProgram({ dir, name: 'tailscale', prints: options.tailscale, funnelAllowed: options.funnelAllowed ?? true })
    const cloudflaredBinary = options.cloudflared === undefined ? missing : yield* fakeProgram({ dir, name: 'cloudflared', prints: options.cloudflared })
    const kernel = yield* makeKernel([
      runtimeFixture({ serving: options.serving ?? true, signIn: options.signIn ?? true }),
      makeTunnelPlugin({ tailscaleBinary, cloudflaredBinary, readySeconds: 5, provider: options.provider ?? 'auto' }),
    ])

    const calls = fs.readFileString(path.join(dir, 'calls.log')).pipe(
      Effect.orElseSucceed(() => ''),
      Effect.map(text => text.split('\n').filter(line => line !== '')),
    )
    return { kernel, calls }
  })

const failureOf = <A, R>(effect: Effect.Effect<A, unknown, R>) =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(effect)

    const decoded = Schema.decodeUnknownOption(TunnelFailed)(failure)
    return Option.isSome(decoded) ? decoded.value : yield* Effect.die(`expected TunnelFailed, got ${String(failure)}`)
  })

/** A JSON Schema's `provider` property, as the settings registry reads it: its description and default. */
const SettingField = Schema.Struct({
  properties: Schema.Struct({ provider: Schema.Struct({ description: Schema.String, default: Schema.optionalKey(Schema.String) }) }),
})

const asOwner = { participant: { id: 'owner', kind: 'human' as const }, scope: {}, correlationId: 'test' }

describe('tunnel', () => {
  it.live('nothing runs until a person starts it; Funnel comes first and answers its https URL, owned by whoever started it', () =>
    Effect.gen(function* () {
      const { kernel, calls } = yield* scene({ tailscale: funnelReady, cloudflared: cloudflaredReady })
      const idle = yield* kernel.invoke(tunnelStatus, {})
      assert.strictEqual(idle.url, null)
      assert.deepStrictEqual(yield* kernel.invoke(webPublicOrigin, {}), { origin: null })
      assert.deepStrictEqual(idle.providers, [
        { id: 'tailscale-funnel', usable: true, why: 'Tailscale is connected and this tailnet allows Funnel' },
        { id: 'cloudflared', usable: true, why: 'cloudflared is installed' },
      ])
      assert.strictEqual(idle.preferred, 'tailscale-funnel')
      assert.deepStrictEqual(yield* calls, ['tailscale status --json'], 'reading the status only asks Tailscale whether Funnel may start')
      const started = yield* kernel.invoke(tunnelStart, {}).pipe(Effect.provideService(CurrentInvocation, asOwner))
      assert.strictEqual(started.url, 'https://box-a.tail0000.ts.net:8443')
      assert.strictEqual(started.provider, 'tailscale-funnel')
      assert.strictEqual(started.startedBy, 'owner')
      assert.deepStrictEqual(
        yield* calls,
        [
          'tailscale status --json',
          'tailscale status --json',
          'tailscale serve status --json',
          'tailscale funnel --yes --https=8443 http://127.0.0.1:7340',
          'tailscale status --json',
        ],
        'foreground, never --bg: it dies with its owner',
      )
      assert.deepStrictEqual(yield* kernel.invoke(webPublicOrigin, {}), { origin: started.url }, 'every copied link follows the running URL')
      const again = yield* kernel.invoke(tunnelStart, {})
      assert.strictEqual(again.url, started.url, 'already running answers the same URL')
      assert.strictEqual((yield* calls).filter(call => call.startsWith('tailscale funnel')).length, 1, 'and starts nothing new')
      const stopped = yield* kernel.invoke(tunnelStop, {})
      assert.strictEqual(stopped.url, null)
      assert.include(yield* calls, 'tailscale stopped', 'stop kills the tunnel program')
      assert.deepStrictEqual(yield* kernel.invoke(webPublicOrigin, {}), { origin: null }, 'and links fall back once it stopped')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('Funnel takes a port no `tailscale serve` entry holds, never replacing the owner’s tailnet-only serve', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-tunnel-' })
      const tailscaleBinary = yield* fakeProgram({
        dir,
        name: 'tailscale',
        prints: funnelReady.replace(':8443/', ':10000/'),
        serveStatus: 'Warning: client version differs\n{"TCP":{"443":{"HTTPS":true},"8443":{"HTTPS":true}}}',
      })
      const kernel = yield* makeKernel([runtimeFixture({ serving: true, signIn: true }), makeTunnelPlugin({ tailscaleBinary, readySeconds: 5 })])
      const started = yield* kernel.invoke(tunnelStart, {})
      assert.strictEqual(started.url, 'https://box-a.tail0000.ts.net:10000')
      assert.include(yield* fs.readFileString(path.join(dir, 'calls.log')), 'tailscale funnel --yes --https=10000 http://127.0.0.1:7340')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('the tunnel stops when the server that holds it stops', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-tunnel-' })
      const tailscaleBinary = yield* fakeProgram({ dir, name: 'tailscale', prints: funnelReady })
      yield* Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* makeKernel([runtimeFixture({ serving: true, signIn: true }), makeTunnelPlugin({ tailscaleBinary, readySeconds: 5 })])
          yield* kernel.invoke(tunnelStart, {})
        }),
      )
      assert.include(yield* fs.readFileString(path.join(dir, 'calls.log')), 'tailscale stopped')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a tailnet without Funnel says so and picks cloudflared; asked for Funnel alone it answers Tailscale’s one-click link', () =>
    Effect.gen(function* () {
      const { kernel, calls } = yield* scene({ tailscale: funnelOff, cloudflared: cloudflaredReady, funnelAllowed: false })
      const listed = yield* kernel.invoke(tunnelStatus, {})
      assert.deepStrictEqual(listed.providers[0], { id: 'tailscale-funnel', usable: false, why: 'Funnel is not allowed on this tailnet yet' })
      assert.strictEqual(listed.preferred, 'cloudflared')
      const funnelOnly = yield* failureOf(kernel.invoke(tunnelStart, { provider: 'tailscale-funnel' }))
      assert.strictEqual(funnelOnly.reason, 'funnel-off')
      assert.strictEqual(funnelOnly.link, 'https://login.tailscale.com/f/funnel?node=nFAKE00CNTRL')
      assert.include(funnelOnly.hint, funnelOnly.link ?? '', 'the CLI, which prints the hint, shows the link too')
      assert.include(yield* calls, 'tailscale stopped', 'the waiting funnel was not left running')
      const fallback = yield* kernel.invoke(tunnelStart, {})
      assert.strictEqual(fallback.provider, 'cloudflared')
      assert.strictEqual((yield* calls).filter(call => call.startsWith('tailscale funnel')).length, 1, 'auto did not retry the Funnel it knew was off')
      assert.strictEqual(fallback.url, 'https://quiet-river-fake.trycloudflare.com')
      assert.include(yield* calls, 'cloudflared tunnel --no-autoupdate --url http://127.0.0.1:7340')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('`tunnel.provider` picks the tunnel when both can start; Funnel not allowed and no cloudflared still answers the enable link', () =>
    Effect.gen(function* () {
      const both = yield* scene({ tailscale: funnelReady, cloudflared: cloudflaredReady, provider: 'cloudflared' })
      assert.strictEqual((yield* both.kernel.invoke(tunnelStatus, {})).preferred, 'cloudflared')
      assert.strictEqual((yield* both.kernel.invoke(tunnelStart, {})).provider, 'cloudflared')
      const onlyTailscale = yield* scene({ tailscale: funnelOff, funnelAllowed: false })
      const off = yield* failureOf(onlyTailscale.kernel.invoke(tunnelStart, {}))
      assert.strictEqual(off.reason, 'funnel-off', 'its start shows the one step instead of “nothing installed”')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('tunnel.status says why each tunnel can or cannot start on this machine', () =>
    Effect.gen(function* () {
      const none = yield* (yield* scene({})).kernel.invoke(tunnelStatus, {})
      assert.deepStrictEqual(none.providers, [
        { id: 'tailscale-funnel', usable: false, why: 'Tailscale is not installed' },
        { id: 'cloudflared', usable: false, why: 'cloudflared is not installed' },
      ])
      assert.strictEqual(none.preferred, null)
      const off = yield* (yield* scene({ tailscale: funnelOff, funnelAllowed: false })).kernel.invoke(tunnelStatus, {})
      assert.deepStrictEqual(off.providers[0], { id: 'tailscale-funnel', usable: false, why: 'Funnel is not allowed on this tailnet yet' })
      assert.strictEqual(off.preferred, 'tailscale-funnel', 'an installed Funnel that needs allowing is still what Turn on tries, for its enable link')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('`tunnel.provider` is a described setting whose default is auto', () => {
    const document = Schema.toJsonSchemaDocument(tunnelBuiltin.config).schema
    const provider = Schema.decodeUnknownSync(SettingField)(document).properties.provider
    assert.strictEqual(provider.default, 'auto')
    assert.match(provider.description, /auto/)
  })

  it.live('refuses, running nothing, outside `notre serve`, with sign-in off, or with no tunnel program', () =>
    Effect.gen(function* () {
      const outside = yield* scene({ tailscale: funnelReady, serving: false })
      const notServing = yield* failureOf(outside.kernel.invoke(tunnelStart, {}))
      assert.strictEqual(notServing.reason, 'not-serving')
      assert.include(notServing.hint, 'notre tunnel start --remote')
      const open = yield* scene({ tailscale: funnelReady, signIn: false })
      const signInOff = yield* failureOf(open.kernel.invoke(tunnelStart, {}))
      assert.strictEqual(signInOff.reason, 'sign-in-off')
      assert.include(signInOff.hint, 'notre plugins enable web-auth')
      const bare = yield* scene({})
      const none = yield* failureOf(bare.kernel.invoke(tunnelStart, {}))
      assert.strictEqual(none.reason, 'not-installed')
      assert.include(none.hint, 'cloudflared')
      for (const each of [outside, open, bare]) assert.notInclude((yield* each.calls).join('\n'), 'funnel --yes', 'no tunnel started')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
