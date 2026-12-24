import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runCliIn, startCli } from '@notrecode/cli-testing'
import { scratch } from '@notrecode/cli-testing/scratch'
import { Effect, FileSystem, Path, Ref, Schedule, Schema } from 'effect'

const Runs = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      runId: Schema.String,
      threadId: Schema.NullOr(Schema.String),
      state: Schema.String,
      reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
)

/**
 * The installation runs tools unasked and one repository asks before each. The server booted elsewhere applies the
 * installation's settings, so a turn a mail starts in that repository must never reach it.
 */
describe('a mail to a thread of a stricter project, beside a live notre serve', () => {
  it.live(
    'starts a turn that the server does not run unasked and that is not lost',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ approvals: { mode: 'full-access' }, trust: { default: 'trusted' } }))
        const strict = path.join(dirs.root, 'strict')
        yield* fs.makeDirectory(path.join(strict, '.notrecode'), { recursive: true })
        yield* fs.writeFileString(path.join(strict, '.notrecode', 'config.json'), JSON.stringify({ approvals: { mode: 'ask' } }))
        const marker = path.join(dirs.root, 'ran-unasked')
        const script = path.join(dirs.root, 'turns.json')
        yield* fs.writeFileString(
          script,
          JSON.stringify([
            { match: 'first-turn', text: ['Hello.'] },
            { match: 'strict-mail', toolCalls: [{ name: 'shell_run', params: { command: `touch '${marker}'` } }] },
            { match: 'strict-mail', text: ['Ran the tool.'] },
          ]),
        )
        const env = { NOTRECODE_SCRIPTED_MODEL: script }
        const serve = yield* startCli({ home: dirs.home, project: dirs.project, args: ['serve', '--port', '0'], env })
        yield* serve.nextLine
        yield* Effect.addFinalizer(() => serve.stop)
        const notre = (project: string, args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project, args, env })

        const threadsSeen = new Set<string>()
        // Once from the project itself, once from a folder that runs under the server's settings.
        for (const [index, sender] of [strict, dirs.project].entries()) {
          // A mail wakes the agent that works in a thread, so the thread has had a turn; it ran no tool.
          const first = yield* notre(strict, ['chat', 'first-turn', '--local'])
          assert.isTrue(first.success, first.output)
          const before = yield* Effect.flatMap(notre(strict, ['runs', 'list', '--json']), listed => Schema.decodeUnknownEffect(Runs)(listed.stdout))
          const threadId = before.find(run => run.state === 'completed' && !threadsSeen.has(run.threadId ?? ''))?.threadId ?? ''
          assert.notStrictEqual(threadId, '', `no first turn ${index}: ${JSON.stringify(before)}`)
          threadsSeen.add(threadId)
          const known = new Set(before.map(run => run.runId))
          const runs = notre(strict, ['runs', 'list', '--thread', threadId, '--json']).pipe(
            Effect.flatMap(listed => Schema.decodeUnknownEffect(Runs)(listed.stdout)),
            Effect.map(all => all.filter(run => !known.has(run.runId))),
          )
          const sent = yield* notre(sender, ['agents', 'send', `thread:${threadId}`, '--body', 'strict-mail'])
          assert.isTrue(sent.success, `${sent.failure?.message ?? ''}\n${sent.output}`)
          // Parked on the project's own approval, or written down as waiting with the reason: both hold the tool back.
          const last = yield* Ref.make<typeof Runs.Type>([])
          const seen = yield* runs.pipe(
            Effect.tap(all => Ref.set(last, all)),
            Effect.repeat({
              schedule: Schedule.spaced('200 millis'),
              until: all => all.some(run => ['waitingApproval', 'completed', 'failed'].includes(run.state) || (run.reason ?? '').includes('approvals.mode')),
            }),
            Effect.timeoutOrElse({
              // A turn whose command ended mid-drive is found by the server's sweep: its lease, the grace after it, one tick.
              duration: '100 seconds',
              orElse: () => Effect.flatMap(Ref.get(last), all => Effect.die(new Error(`nothing settled; ${sent.output}; runs: ${JSON.stringify(all)}`))),
            }),
          )
          assert.isFalse(yield* fs.exists(marker), `the tool ran unasked: ${JSON.stringify(seen)}`)
          assert.isFalse(
            seen.some(run => ['completed', 'failed', 'cancelled'].includes(run.state)),
            `the turn still waits: ${JSON.stringify(seen)}`,
          )
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // One serve and about ten commands, each a boot of the whole CLI on one home.
    300_000,
  )
})
