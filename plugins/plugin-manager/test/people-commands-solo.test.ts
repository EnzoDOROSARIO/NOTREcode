import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runCliIn } from '@notrecode/cli-testing'
import { scratch, type Scratch, sharingScratch } from '@notrecode/cli-testing/scratch'
import { Effect, type Scope } from 'effect'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

const notre = (dirs: Scratch, args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

describe('a people command on a solo home (M36)', () => {
  live(
    'refuses early in the normal off words, with the reason and notre sharing start beside the plugin’s own switch',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // A fresh home is solo: the boot leaves members, invitations and comments out (M34). The plugin is off like any
        // built-in that is off (PR #82 review 2, point 1): its own switch turns it on alone, and Share turns sharing on.
        for (const [args, plugin] of [
          [['invites', 'list', 't1'], 'invites'],
          [['comments', 'list', 't1'], 'comments'],
          [['orgs', 'list'], 'members'],
        ] as const) {
          const refused = yield* notre(dirs, args)
          assert.isFalse(refused.success, refused.output)
          assert.strictEqual(refused.failure?.code, 'unknown_command', `${args.join(' ')}: ${refused.output}`)
          assert.include(refused.failure?.message ?? '', `the ${plugin} plugin is built in and disabled while only you use this installation`, args.join(' '))
          assert.include(refused.failure?.hint ?? '', `notre plugins enable ${plugin}`, args.join(' '))
          assert.include(refused.failure?.hint ?? '', 'notre sharing start', args.join(' '))
        }
      }),
    120_000,
  )

  live(
    'names notre sharing start on the bundle too, whose snapshot lists every people command',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // The shipped binary answers from its snapshot, written for a home that shares: `notre invites list` is a line its
        // table knows, so the guard let it boot, and the boot's missing operation named `notre plugins enable invites`.
        const refused = yield* Effect.ensuring(
          Effect.andThen(
            Effect.sync(() => {
              Reflect.set(globalThis, 'NOTRE_BUILD_ID', 'solo-bundle')
            }),
            notre(dirs, ['invites', 'list', 't1']),
          ),
          Effect.sync(() => {
            Reflect.deleteProperty(globalThis, 'NOTRE_BUILD_ID')
          }),
        )
        assert.isFalse(refused.success, refused.output)
        assert.strictEqual(refused.failure?.code, 'unknown_command', refused.output)
        assert.include(refused.failure?.message ?? '', 'the invites plugin is built in and disabled while only you use this installation')
        assert.include(refused.failure?.hint ?? '', 'notre sharing start')
      }),
    120_000,
  )

  live(
    'names notre sharing start for an operation run by its id too',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // `notre ops run invites.list` boots and asks the kernel, whose UnknownOperation names the plugin's own switch:
        // the same wrong hint the command line had before M36, on the generic spelling of the same call.
        for (const [args, plugin] of [
          [['ops', 'run', 'invites.list', '{}'], 'invites'],
          [['ops', 'watch', 'comments.watch', '{"thread":"t1"}'], 'comments'],
        ] as const) {
          const refused = yield* notre(dirs, args)
          assert.isFalse(refused.success, refused.output)
          assert.include(refused.failure?.hint ?? '', 'notre sharing start', `${args.join(' ')}: ${refused.output}`)
          assert.include(refused.failure?.hint ?? '', `The ${plugin} plugin`, args.join(' '))
          assert.include(refused.failure?.hint ?? '', `notre plugins enable ${plugin}`, args.join(' '))
        }
      }),
    120_000,
  )

  live(
    'on a home that shares, the same command is served',
    () =>
      Effect.gen(function* () {
        const dirs = yield* sharingScratch
        const listed = yield* notre(dirs, ['orgs', 'list'])
        assert.isTrue(listed.success, listed.output)
      }),
    120_000,
  )

  live(
    'notre join with the relay off names both plugins it needs, pairing before relay, and following that lets it join',
    () =>
      Effect.gen(function* () {
        // 2026-12-22: the hint named only `notre plugins enable relay`, which refuses with "relay needs pairing".
        const dirs = yield* scratch
        const refused = yield* notre(dirs, ['join', 'notre-door-1:x'])
        assert.isFalse(refused.success, refused.output)
        assert.include(refused.failure?.message ?? '', 'the relay is not enabled in this installation')
        const hint = refused.failure?.hint ?? ''
        const pairing = hint.indexOf('notre plugins enable pairing')
        assert.isAtLeast(pairing, 0, hint)
        assert.isAbove(hint.indexOf('notre plugins enable relay'), pairing, hint)
        for (const plugin of ['pairing', 'relay']) {
          const enabled = yield* notre(dirs, ['plugins', 'enable', plugin])
          assert.isTrue(enabled.success, enabled.output)
        }
        const joining = yield* notre(dirs, ['join', 'notre-door-1:x'])
        assert.notInclude(joining.failure?.message ?? '', 'the relay is not enabled', joining.output)
      }),
    60_000,
  )
})

describe('notre status on a solo home (M36)', () => {
  live(
    'says in its Installation block that only you use this installation',
    () =>
      Effect.gen(function* () {
        const status = yield* notre(yield* scratch, ['status'])
        assert.isTrue(status.success, status.output)
        assert.match(status.stdout, /^ {2}sharing +Solo: only you use this installation$/mu)
      }),
    20_000,
  )
})
