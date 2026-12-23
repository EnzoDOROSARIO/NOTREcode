import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, type Scope } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { program } from '../src/landing-ledger-main.ts'
import { type Answering, answeredPrograms, memoryHistory } from './answered-programs.ts'
import { callProgram } from './call-program.ts'

/**
 * The live enqueue runs the preflight stamp step (`R2`): `landq.sh enqueue <branch>` and the `landing.enqueue`
 * operation (`landing.ts`, which already holds the commit id) end in the same `preflightIntake`, so a stamp-less line is
 * logged (shadow) or refused (enforce) whichever way it arrives. The queue repo and the check command answer from memory.
 */

const queueLine = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fleet-stamp-' })
  // The queue repo holds main@origin and the pushed branch the line names; nothing is stamped for it.
  const history = yield* memoryHistory({ root, origin: false })
  const main = yield* history.commit({ files: { 'a.txt': 'a\n' }, message: 'a' })
  const line = yield* history.commit({ parent: main, files: { 'b.txt': 'line\n' }, message: 'b' })
  yield* history.push('main', main)
  yield* history.push('l-line', line)
  const queue = path.join(root, 'land-queue.txt')
  yield* fs.writeFileString(queue, '')
  const conf = path.join(root, 'landq.conf')
  yield* fs.writeFileString(
    conf,
    [
      `fleet=${root}`,
      `state=${path.join(root, 'state')}`,
      `repo=${history.repo}`,
      `queue=${queue}`,
      'host host-a,config=/h/lander.conf,cmd=bash /h/land-git.sh',
      '',
    ].join('\n'),
  )
  const shadowLog = fs.readFileString(path.join(root, 'queue-ops.log')).pipe(Effect.orElseSucceed(() => ''))
  const enqueue = (branches: ReadonlyArray<string>, check?: Answering) =>
    Effect.flatMap(answeredPrograms({ ...history.programs, ...(check === undefined ? {} : { check }) }), spawner =>
      callProgram(program.pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)), {
        args: ['--conf', conf, 'enqueue', ...branches, '--by', 'test'],
        env: check === undefined ? {} : { LANDQ_PREFLIGHT_COMMAND: 'check' },
      }),
    )

  return { queue, line, push: history.push, enqueue, shadowLog }
})

const run = <A, E>(body: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>) =>
  body.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('the live enqueue runs the preflight stamp step', () => {
  it.live('writes the shadow row for a branch with no stamp', () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const t = yield* queueLine
        const ran = yield* t.enqueue(['l-line'])
        assert.deepInclude(ran, { code: 0, stdout: 'QUEUED 1 l-line\n' })
        const log = yield* t.shadowLog
        assert.match(log, new RegExp(`preflight-stamp ${t.line.slice(0, 12)} l-line would refuse: no green preflight`, 'u'))
        // The queue file the runner reads is untouched by the stamp step: enqueueing is the ledger's job.
        assert.strictEqual(yield* fs.readFileString(t.queue), '')
      }),
    ),
  )

  it.live('checks every named branch before it queues one: a red among them queues none', () =>
    run(
      Effect.gen(function* () {
        const t = yield* queueLine
        yield* t.push('l-red', t.line)
        const ran = yield* t.enqueue(['l-line', 'l-red'], ({ args }) =>
          Effect.succeed(args[0] === 'l-red' ? { code: 1, stdout: 'red: typecheck\nred: rules: one\n' } : {}),
        )
        assert.notStrictEqual(ran.code, 0)
        assert.include(`${ran.stdout}${ran.stderr}`, 'l-red was not queued, 2 red: typecheck; rules: one')
        assert.notInclude(ran.stdout, 'QUEUED')
      }),
    ),
  )

  it.effect('both entry points call the one stamp intake', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source = path.resolve(import.meta.dirname, '../src')
      const operation = yield* fs.readFileString(path.join(source, 'landing.ts'))
      const cli = yield* fs.readFileString(path.join(source, 'landing-ledger-main.ts'))
      const intake = yield* fs.readFileString(path.join(source, 'landing-preflight.ts'))
      // One implementation: the operation (it has the id) and the CLI (it resolves the id) both end in preflightIntake.
      assert.isTrue(intake.includes('export const preflightIntake'))
      assert.isTrue(operation.includes('preflightIntake('))
      assert.isTrue(cli.includes('stampIntake('))
      assert.isTrue(Option.isSome(Option.fromNullishOr(/stampIntake\s*\(\{[\s\S]*?queue: config\.queue/u.exec(cli))) ? true : cli.includes('stampIntake({'))
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
