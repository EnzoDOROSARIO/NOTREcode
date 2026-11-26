import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { runCliIn, scratch, type Scratch } from './harness.ts'

/**
 * Turning federation on, and sharing a thread once it is: the refusals must name this installation's own home (not a
 * hardcoded `~/.maocode`), the command that turns the switch on, and how the other person gets the id `--with` wants.
 * Likewise a thread shared with no organization has to name the next step (QA 2026-11-26, C4).
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** What the binary prints: stdout and stderr, then the failure and hint `main` renders for it. */
const run = (dirs: Scaffold, args: ReadonlyArray<string>) =>
  Effect.map(runCliIn({ home: dirs.home, project: dirs.project, args }), result => ({
    ...result,
    text: `${result.output}${result.failure === undefined ? '' : `error: ${result.failure.message}\nhint: ${result.failure.hint}\n`}`,
  }))

type Scaffold = Scratch

describe('the federation refusal guides instead of naming a JSON edit', () => {
  live(
    'mao federation id and threads remote list name the real home and how to turn it on',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        for (const args of [
          ['federation', 'id'],
          ['threads', 'remote', 'list'],
        ]) {
          const refused = yield* run(dirs, args)
          assert.isFalse(refused.success, `mao ${args.join(' ')} is refused while federation is off`)
          assert.include(refused.text, 'mao config set federation.enabled true', refused.text)
          assert.include(refused.text, dirs.home, 'the real home is named, not ~/.maocode')
          assert.notInclude(refused.text, '~/.maocode/config.json', refused.text)
          assert.include(refused.text, 'mao federation id', 'the teammate gets their id from this command')
        }
      }),
    60_000,
  )

  live(
    'mao threads share with no organization gives the next step',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const created = yield* run(dirs, ['threads', 'new', 'Share me'])
        assert.isTrue(created.success, created.output)
        const thread = created.stdout.trim().split('\n')[0] ?? ''
        const shared = yield* run(dirs, ['threads', 'share', thread])
        assert.isTrue(shared.success, shared.output)
        assert.include(shared.output, 'mao orgs create', shared.output)
      }),
    // Three CLI boots: create, share, and the runtime each one opens.
    60_000,
  )
})
