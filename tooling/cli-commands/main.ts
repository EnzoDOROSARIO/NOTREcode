#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Path, Runtime, Schema, Stdio } from 'effect'
import { CliCommands, commandsDirectory } from './commands.ts'

/**
 * `node --run commands:check [--root <dir>]`: the command files `apps/cli` may still hold, each with its reason. A file
 * that is not a bootstrap command fails, and so does a row that does not say what the bootstrap keeps. The rule itself is
 * `CliCommands.check`, which `apps/cli/test/core-commands.test.ts` calls too: one implementation, one verdict.
 */

class UnlistedCommands extends Schema.TaggedError<UnlistedCommands>()('UnlistedCommands', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const at = args.indexOf('--root')
  const root = at === -1 ? path.resolve(import.meta.dirname, '../..') : path.resolve(args[at + 1] ?? '.')
  const { files, unlisted } = yield* CliCommands.check({ root })
  for (const { file, problem } of unlisted) yield* Console.error(`✗ ${file}: ${problem}`)
  if (unlisted.length === 0) {
    return yield* Console.log(`commands: ${String(files.length)} bootstrap command file(s) under ${commandsDirectory}, each with its reason`)
  }
  return yield* new UnlistedCommands({
    message: `${String(unlisted.length)} command file(s) under ${commandsDirectory} break the bootstrap rule.`,
    hint: 'Move each one to its owning plugin’s `notrecode.cli` module, or delete its row once the move lands.',
  })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
