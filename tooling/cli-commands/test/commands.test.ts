import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { CliCommands, commandsDirectory, coreCommands } from '../commands.ts'

/**
 * The bootstrap rule on a fixture tree, so its failure is a test rather than a line someone reads: `apps/cli` holds the
 * declared command files and nothing else, and every row says what the bootstrap keeps. The real tree is judged by the
 * same `CliCommands.check` from `node --run commands:check` and from `apps/cli/test/core-commands.test.ts`.
 */

/** A scratch repository holding `apps/cli/src/commands` and the files a test asks for. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'cli-commands-' })
  const write = (file: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(path.join(root, commandsDirectory, file)), { recursive: true })
      yield* fs.writeFileString(path.join(root, commandsDirectory, file), 'export const command = 1\n')
    })
  for (const file of Object.keys(coreCommands)) yield* write(file)

  return { root, write }
})

describe('the bootstrap command rule', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('the declared bootstrap files and nothing else pass', () =>
      Effect.gen(function* () {
        const { root } = yield* scratch
        const check = yield* CliCommands.check({ root })
        assert.deepStrictEqual(check.unlisted, [])
        assert.deepStrictEqual(check.files, Object.keys(coreCommands).toSorted())
      }),
    )

    it.effect('a planted command file fails, naming the file and the move that settles it', () =>
      Effect.gen(function* () {
        const { root, write } = yield* scratch
        yield* write('budgets.ts')
        const check = yield* CliCommands.check({ root })
        assert.deepStrictEqual(
          check.unlisted.map(entry => entry.file),
          [`${commandsDirectory}/budgets.ts`],
          'a new hand-written command belongs in its plugin, and the verdict names the file',
        )
        assert.include(check.unlisted[0]?.problem ?? '', '`notrecode.cli` manifest', 'the failure says where the command moves to')
      }),
    )

    it('a row whose file is gone is a violation too, so a move deletes its row', () => {
      const violations = CliCommands.judge({ files: ['guide.ts'], core: { 'guide.ts': 'keep: the guide is help text', 'logs.ts': 'keep: reads the log slot' } })
      assert.deepStrictEqual(
        violations.map(entry => entry.file),
        [`${commandsDirectory}/logs.ts`],
        'the list may only shrink by deleting the row of the file that moved',
      )
    })

    it('a row that does not say what the bootstrap keeps is a violation of its own', () => {
      const violations = CliCommands.judge({ files: ['guide.ts'], core: { 'guide.ts': 'moves to a plugin later' } })
      assert.deepStrictEqual(
        violations.map(entry => entry.file),
        [`${commandsDirectory}/guide.ts`],
        'a row that says the file still moves hides that move: the row must open with `keep:`',
      )
      assert.include(violations[0]?.problem ?? '', '`keep:`')
      // The real list opens every row with it, so the tree is clean and the rule still bites on a row that drifts.
      for (const [file, reason] of Object.entries(coreCommands)) assert.isTrue(reason.startsWith('keep:'), `${file} opens its reason with \`keep:\``)
    })

    it.effect('a directory that holds no command file fails instead of passing on an empty walk', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'cli-commands-empty-' })
        const check = yield* CliCommands.check({ root })
        assert.deepStrictEqual(
          check.unlisted.map(entry => entry.file),
          [commandsDirectory],
          'a moved directory is a broken read, never a clean tree',
        )
      }),
    )
  })
})
