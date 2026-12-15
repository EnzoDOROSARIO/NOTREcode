import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { makeTailscalePlugin, tailscaleMachines } from '@notrecode/tailscale'
import { fakeTailscale, type FakeTailscale } from './fake-tailscale.ts'

/**
 * `tailscale.machines` against a real fake `tailscale`: the peer list `tailscale status --json` prints, online machines
 * first, this machine out. Fixtures are synthetic (`box-a.tail0000.ts.net`, `100.64.0.x`), never the owner's tailnet.
 */

/** One fixture file, read through the real FileSystem. */
const fixture = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fs.readFileString(yield* path.fromFileUrl(new URL(`./fixtures/${name}`, import.meta.url)))
  })

const kernelOf = (fake: FakeTailscale) => makeKernel([makeTailscalePlugin({ binary: fake.binary, timeoutSeconds: 5 })])

/** The doctor operation, as much of it as this plugin reads and writes back: the real one lives in the runtime. */
const doctorFindingSchema = Schema.Struct({
  check: Schema.String,
  status: Schema.Literals(['ok', 'warn', 'fail', 'skipped']),
  summary: Schema.String,
  hint: Schema.NullOr(Schema.String),
})
const installationDoctor = defineOperation({
  id: 'installation.doctor',
  kind: 'query',
  description: 'A fixture doctor: the report the tailscale plugin appends its finding to.',
  input: Schema.Struct({}),
  output: Schema.Struct({ worst: Schema.Literals(['ok', 'warn', 'fail']), findings: Schema.Array(doctorFindingSchema) }),
})
const doctorPlugin = definePlugin({
  id: 'doctor-fixture',
  version: '1.0.0',
  operations: [installationDoctor],
  setup: Effect.succeed([contribute(installationDoctor).impl({ name: 'fixture', run: () => Effect.succeed({ worst: 'ok' as const, findings: [] }) })]),
})

/** A Tailscale refusal decoded from what the kernel answered: the fields a test reads, no cast. */
const Refusal = Schema.Struct({
  _tag: Schema.Literal('TailscaleUnavailable'),
  reason: Schema.Literals(['not-installed', 'not-connected', 'permission', 'https', 'timeout', 'failed']),
  message: Schema.String,
  hint: Schema.String,
})

/** The typed Tailscale refusal of a call, never the kernel's own input error: a call that fails otherwise is a test bug. */
const refusalOf = <A>(effect: Effect.Effect<A, unknown>) =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(effect)

    const decoded = Schema.decodeUnknownOption(Refusal)(failure)
    return Option.isSome(decoded) ? decoded.value : yield* Effect.die(`expected a TailscaleUnavailable, got ${String(failure)}`)
  })

describe('tailscale.machines', () => {
  it.live('lists online tailnet machines first, self excluded, from `tailscale status --json`', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* fakeTailscale({ status: yield* fixture('status.json') })
        const kernel = yield* kernelOf(fake)
        const answer = yield* kernel.invoke(tailscaleMachines, {})
        assert.strictEqual(answer.tailnet, 'tail0000.ts.net')
        assert.deepInclude(answer.self, { name: 'box-a', dnsName: 'box-a.tail0000.ts.net', os: 'macOS', address: '100.64.0.1', online: true })
        assert.deepStrictEqual(
          answer.machines.map(machine => [machine.name, machine.os, machine.address, machine.online]),
          [
            ['box-b', 'linux', '100.64.0.2', true],
            ['box-c', 'windows', '100.64.0.3', true],
            ['phone-a', 'iOS', '100.64.0.4', false],
          ],
          'online first then by name, the self mirror left out, and a peer with no MagicDNS address kept by name',
        )
        assert.strictEqual(answer.machines[2]?.lastSeen, Date.parse('2026-12-04T09:30:00.5Z'))
        assert.isNull(answer.machines[0]?.lastSeen ?? null, 'an online machine has no last-seen')
        assert.deepStrictEqual(
          (yield* fake.calls).map(call => call.join(' ')),
          ['status --json'],
        )
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('reads the whole status of a real macOS Tailscale app (15 KB, past the 4 KB output tail)', () =>
    Effect.scoped(
      Effect.gen(function* () {
        // The macOS app's own `tailscale status --json`, redacted to synthetic names and addresses with its shape and size kept.
        const status = yield* fixture('status-macos-app.json')
        assert.isAbove(status.length, 4_000)
        const kernel = yield* kernelOf(yield* fakeTailscale({ status }))
        const answer = yield* kernel.invoke(tailscaleMachines, {})
        assert.strictEqual(answer.tailnet, 'tail0000.ts.net')
        assert.deepInclude(answer.self, { name: 'box-a', dnsName: 'box-a.tail0000.ts.net', os: 'macOS', address: '100.64.0.1', online: true })
        assert.strictEqual(answer.machines.length, 10)
        assert.deepStrictEqual(
          answer.machines.slice(0, 2).map(machine => [machine.name, machine.online]),
          [
            ['box-c', true],
            ['box-d', true],
          ],
        )
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('reads the status JSON behind warning lines the CLI prints before it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const status = `Warning: client version "1.102.4" != tailscaled server version "1.100.0"\nHealth check: some DNS servers unreachable\n${yield* fixture('status.json')}`
        const kernel = yield* kernelOf(yield* fakeTailscale({ status }))
        const answer = yield* kernel.invoke(tailscaleMachines, {})
        assert.strictEqual(answer.self.name, 'box-a')
        assert.strictEqual(answer.machines.length, 3)
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('answers a missing binary as not-installed with the install hint, and starts nothing else', () =>
    Effect.scoped(
      Effect.gen(function* () {
        // A path no machine has: the spawn fails NotFound, never a raw platform error on the caller's terminal.
        const kernel = yield* kernelOf({
          binary: '/nonexistent/notrecode-tailscale-not-installed',
          calls: Effect.succeed([]),
          stdin: Effect.succeed(''),
          setServeStatus: () => Effect.void,
        })
        const failure = yield* refusalOf(kernel.invoke(tailscaleMachines, {}))
        assert.strictEqual(failure._tag, 'TailscaleUnavailable')
        assert.strictEqual(failure.reason, 'not-installed')
        assert.include(failure.hint, 'https://tailscale.com/download')
        assert.include(failure.hint, 'notre config set tailscale.binary')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('adds a tailscale finding to `notre doctor`, with the install hint when the program is missing', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* fakeTailscale({ status: yield* fixture('status.json') })
        const healthy = yield* makeKernel([doctorPlugin, makeTailscalePlugin({ binary: fake.binary, timeoutSeconds: 5 })])
        const ok = yield* healthy.invoke(installationDoctor, {})
        assert.deepInclude(
          ok.findings.find(finding => finding.check === 'tailscale'),
          {
            status: 'ok',
            hint: null,
          },
        )
        assert.include(ok.findings.find(finding => finding.check === 'tailscale')?.summary, '3 tailnet machines reachable on tail0000.ts.net')

        const broken = yield* makeKernel([doctorPlugin, makeTailscalePlugin({ binary: '/nonexistent/notrecode-tailscale-not-installed', timeoutSeconds: 5 })])
        const warning = (yield* broken.invoke(installationDoctor, {})).findings.find(finding => finding.check === 'tailscale')
        assert.strictEqual(warning?.status, 'warn')
        assert.include(warning?.hint, 'https://tailscale.com/download')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('answers a logged-out tailnet as not-connected with the `tailscale up` hint', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* fakeTailscale({
          status: JSON.stringify({ BackendState: 'NeedsLogin', Self: { HostName: 'box-a' }, Peer: {} }),
        })
        const kernel = yield* kernelOf(fake)
        const failure = yield* refusalOf(kernel.invoke(tailscaleMachines, {}))
        assert.strictEqual(failure.reason, 'not-connected')
        assert.include(failure.hint, 'tailscale up')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
