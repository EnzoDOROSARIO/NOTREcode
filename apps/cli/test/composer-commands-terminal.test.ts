import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ComposerCommands } from '@maocode/cli-plugin/composer-commands'
import { Effect, Schema } from 'effect'
import { generatedArgv } from '../src/exposed/slash-argv.ts'
import { builtinOperations } from '../src/exposed/builtin-operations.gen.ts'
import { exposedPlan } from '../src/exposed/plan.ts'
import { runCliIn, scratch } from './harness.ts'

/**
 * The REPL's `/fork`, `/handoff`, `/rewind`, `/inbox` and `/usage` are no longer the shell's: each is its plugin's
 * `ComposerCommand` (ownership-round-2 S3). Read from a real installation's `ui.contributions`, each one runs an operation
 * in a terminal, moves to the thread its answer names where it should, and takes the words its operation's `mao` command
 * takes.
 */

const expected = {
  fork: { plugin: 'threads', operation: 'threads.fork', opens: 'id', words: ['--at-seq', '3'] },
  handoff: { plugin: 'handoff', operation: 'threads.handoff', opens: 'handoff.threadId', words: ['--agent', 'codex', '--mode', 'continue'] },
  rewind: { plugin: 'checkpoints', operation: 'checkpoints.rewind', opens: 'conversation.threadId', words: ['cp-1'] },
  inbox: { plugin: 'inbox', operation: 'inbox.list', opens: undefined, words: ['--status', 'all'] },
  usage: { plugin: 'usage', operation: 'usage.report', opens: undefined, words: ['--group-by', 'thread'] },
} as const

describe('the plugin commands a terminal runs', () => {
  it.effect(
    'each of /fork /handoff /rewind /inbox /usage is its plugin’s, runs an operation, and parses its words with that operation’s mao grammar',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const listed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['ui', 'contributions', '--json'] })
        assert.strictEqual(listed.failure, undefined, listed.stderr)
        const commands = ComposerCommands.read(Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(listed.stdout))
        for (const [slash, want] of Object.entries(expected)) {
          const command = commands.find(each => each.slash === slash)
          assert.isDefined(command, `/${slash} is contributed`)
          if (command === undefined) continue
          assert.deepStrictEqual([command.plugin, command.operation, command.opens], [want.plugin, want.operation, want.opens], `/${slash}`)
          const generated = exposedPlan.forOperation({ operations: builtinOperations, operation: command.operation })
          assert.isDefined(generated, `${command.operation} has a mao grammar`)
          if (generated !== undefined) assert.isDefined(generatedArgv(generated, want.words), `/${slash} ${want.words.join(' ')} parses`)
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots a scratch installation through `mao ui contributions`.
    30_000,
  )
})
