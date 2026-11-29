import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { runCliIn, runMainIn, scratch, type Scratch } from './harness.ts'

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

/** Federation on, so a command reaches its own checks instead of stopping at the switch. */
const federationOn = (dirs: Scaffold) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ federation: { enabled: true, publicUrl: 'http://127.0.0.1:4999' } }))
  })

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

/**
 * Pairing and sharing both hand a person a value from somewhere else — an invitation another installation printed, a
 * relay this one is not connected through. A refusal about either leads to a runnable command: where a good value comes
 * from, and the command that turns the missing half on. Never a config key to hand-edit, and never the generic usage
 * fallback (golden rule 11, O4/O6).
 */
describe('a pairing refusal names the next runnable command', () => {
  live(
    'an invitation that is not JSON is refused as an invitation, naming where a good one comes from',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* federationOn(dirs)
        const refused = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['accept', 'not json'] })
        assert.notStrictEqual(refused.exitCode, 0, '`not json` is not an invitation')
        assert.strictEqual(refused.stdout, '', 'a refusal is stderr only')
        assert.strictEqual(refused.exitCode, 1)
        assert.include(refused.stderr, 'the invitation is not readable JSON from another installation', refused.stderr)
        assert.include(refused.stderr, 'mao share', 'the hint says which command prints a good one')
        assert.notInclude(refused.stderr, '`mao ops`', 'never the generic usage fallback for a value, not a command')
      }),
    60_000,
  )

  live(
    'a relay that is off names the commands that turn it on, not settings to hand-edit',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const refused = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['devices', 'list'] })
        assert.notStrictEqual(refused.exitCode, 0, 'the relay is off in a fresh home')
        assert.strictEqual(refused.stdout, '', 'a refusal is stderr only')
        assert.strictEqual(refused.exitCode, 1)
        assert.include(refused.stderr, 'the relay is not enabled in this installation', refused.stderr)
        assert.include(refused.stderr, 'mao plugins enable relay')
        assert.include(refused.stderr, 'mao config set relay.url', 'the URL is a command, not a key to edit')
        assert.notInclude(refused.stderr, 'relay.url (wss')
        assert.notInclude(refused.stderr, 'relay.appUrl (https', 'no config file to hand-edit')
      }),
    60_000,
  )
})
