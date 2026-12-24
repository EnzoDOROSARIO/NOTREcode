import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { runProgram } from '../../vitest/run-program.ts'
import { program } from '../static-diff-main.ts'

/**
 * A lander's base-status records only exist for the main shas main-check finished, so a gate whose base is a newer main
 * read "no base-status record" on every static red (2026-12-19..20: every static-diff line in the ledger said unknown).
 * `--base` takes main's first-parent chain, tip first: the nearest record decides, and the answer names which sha it read.
 */
const capture = new URL('./fixtures/static-diff/lint-all-captured.txt', import.meta.url).pathname
const tip = 'a'.repeat(40)
const ancestor = 'b'.repeat(40)

const run = (args: ReadonlyArray<string>) => runProgram(program, { args })

const withRecord = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const state = yield* fs.makeTempDirectoryScoped()
  const rows = yield* run(['--step', 'lint', '--output', capture, '--findings'])
  const diagnostics = rows.stdout.split('\n').filter(line => line !== '')
  yield* fs.makeDirectory(path.join(state, 'base-status'))
  yield* fs.writeFileString(path.join(state, 'base-status', `${ancestor}.json`), JSON.stringify({ sha: ancestor, diagnostics }))

  return { state, diagnostics }
})

describe('static-diff root', () => {
  it.effect('names a finding by its place in the checkout when the root is a link to it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const work = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
      yield* fs.makeDirectory(`${work}/real`)
      yield* fs.symlink(`${work}/real`, `${work}/link`)
      const fixture = new URL('./fixtures/static-diff/typecheck-unicode-absolute.txt', import.meta.url).pathname
      yield* fs.writeFileString(`${work}/log`, (yield* fs.readFileString(fixture)).replaceAll('/ws/', `${work}/real/`))
      const answer = yield* run(['--step', 'typecheck', '--output', `${work}/log`, '--root', `${work}/link`, '--findings'])
      assert.include(answer.stdout, '<ws>/')
      assert.notInclude(answer.stdout, work)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

describe('static-diff base chain', () => {
  it.effect('reads the nearest ancestor record when the tip has none, and names that sha', () =>
    Effect.gen(function* () {
      const { state, diagnostics } = yield* withRecord
      assert.isAbove(diagnostics.length, 0)
      const answer = yield* run(['--step', 'lint', '--output', capture, '--base', `${tip},${ancestor}`, '--state', state])
      assert.strictEqual(answer.code, 0, answer.stdout)
      assert.include(answer.stdout, `record of ${ancestor.slice(0, 12)}, 1 commit below the base`)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('stays unknown when no sha of the chain has a record', () =>
    Effect.gen(function* () {
      const { state } = yield* withRecord
      const answer = yield* run(['--step', 'lint', '--output', capture, '--base', tip, '--state', state])
      assert.strictEqual(answer.code, 3, answer.stdout)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
