import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { program } from '../src/landing-ledger-main.ts'
import { realHistory } from './answered-programs.ts'
import { callProgram } from './call-program.ts'

/**
 * `landq.sh enqueue` refuses a branch origin does not have before it takes a seq: such a line used to wait its turn
 * and then come back `NOT_PUSHED no origin/<branch>` from the lander. This is the enqueue command's case with the real
 * git: a bare repository stands in for origin.
 */

describe('landq enqueue of a branch origin does not have', () => {
  it.live('refuses it with the push command and queues nothing, and queues a pushed one', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fleet-unpushed-' })
      const history = yield* realHistory({ root, origin: true })
      const pushed = yield* history.commit({ files: { 'a.txt': 'a\n' }, message: 'a' })
      yield* history.push('main', pushed)
      yield* history.push('l-pushed', pushed)
      const conf = path.join(root, 'landq.conf')
      yield* fs.writeFileString(
        conf,
        [`fleet=${root}`, `state=${path.join(root, 'state')}`, `repo=${history.repo}`, 'host host-a,config=/h/lander.conf,cmd=bash /h/land-git.sh', ''].join(
          '\n',
        ),
      )
      const enqueue = (branches: ReadonlyArray<string>) => callProgram(program, { args: ['--conf', conf, 'enqueue', ...branches, '--by', 'test'] })

      const refused = yield* enqueue(['l-pushed', 'l-never-pushed'])
      assert.strictEqual(refused.code, 1)
      assert.include(refused.stdout, 'not on origin, nothing queued: l-never-pushed')
      assert.notInclude(refused.stdout, 'QUEUED')

      const queued = yield* enqueue(['l-pushed'])
      assert.strictEqual(queued.code, 0)
      assert.match(queued.stdout, /^QUEUED \d+ l-pushed$/mu)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
