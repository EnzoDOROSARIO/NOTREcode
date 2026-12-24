import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { enabledBuiltinIds } from '@notrecode/runtime'
import { Context, Effect, FileSystem, Schema } from 'effect'
import { capabilities, cliCatalog } from '../../apps/cli/src/profile.ts'
import { runMain } from '../../apps/cli/src/cli.ts'
import { exposedManifest } from '../../apps/cli/src/exposed/manifest.ts'
import { bufferedOutput, Output } from '../../apps/cli/src/output.ts'
import { withCliRuntime } from '../../apps/cli/src/runtime.ts'
import { SharedRuntime } from '../../apps/cli/src/shared-runtime.ts'
import type { Kernel } from '@notrecode/kernel/kernel-service'
import type { Runtime, Secrets } from '@notrecode/runtime'
import { answerNames, answers, answersFolder, type AnswerName } from './answers.ts'

/**
 * One installation's answers from one boot: `collect.ts` starts this file in an empty home with an empty environment, and
 * it writes `answers/<name>.json` there for each `notre` command of `answers.ts`. Each command runs through the CLI's own
 * `runMain` on the kernel that is already up (`SharedRuntime`, as in the REPL), so its JSON is what `notre` prints; nine
 * processes used to boot the same built-ins to print it. A process of its own, because a plugin that starts something at
 * boot must see the empty home and never the environment of whoever builds the docs.
 */
class AnswerFailed extends Schema.TaggedError<AnswerFailed>()('AnswerFailed', { message: Schema.String }) {}

const quiet = { stdoutIsTerminal: false, noColor: true, dumbTerminal: false }

const answer = Effect.fn('docs answer')(function* (name: AnswerName) {
  const fs = yield* FileSystem.FileSystem
  const output = yield* bufferedOutput
  const code = yield* runMain(answers[name], { environment: quiet }).pipe(Effect.provide(output.layer))
  if (code !== 0) return yield* new AnswerFailed({ message: `notre ${answers[name].join(' ')} exited ${code}: ${(yield* output.stderr).trim()}` })
  yield* fs.writeFileString(`${answersFolder}/${name}.json`, yield* output.stdout)
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const entries = yield* cliCatalog({ enabled: new Set(capabilities), scripted: undefined, autoWorkspace: false })
  yield* fs.makeDirectory(answersFolder)
  // What a fresh installation of one person runs is the entries' own switches, so it needs no boot.
  yield* fs.writeFileString(
    `${answersFolder}/defaults.json`,
    JSON.stringify([...enabledBuiltinIds({ builtins: entries, config: { plugins: { builtin: {} }, sharing: false } })]),
  )
  // Every switch on: the docs describe what the software can do, not only what a fresh install loads.
  yield* fs.writeFileString('config.json', JSON.stringify({ plugins: { builtin: Object.fromEntries(entries.map(entry => [entry.id, { enabled: true }])) } }))
  const boot = yield* bufferedOutput
  yield* withCliRuntime(services =>
    Effect.gen(function* () {
      // Without the boot's own output: it would replace the buffer each command below prints to.
      const context = Context.omit(Output)(yield* Effect.context<Kernel | Runtime | Secrets | Output>())
      // What `operations.contracts` lists, without the 15 MB of JSON Schemas no page reads (2 s of the boot's 15).
      const operations = (yield* services.kernel.operations)
        .map(({ id, kind, description }) => ({ id, kind, description }))
        .sort((left, right) => left.id.localeCompare(right.id))
      yield* fs.writeFileString(`${answersFolder}/contracts.json`, JSON.stringify(operations))
      // Recorded first: a command that lists the generated commands boots a runtime of its own when the manifest is stale.
      yield* exposedManifest.record(services.kernel)
      yield* Effect.forEach(answerNames, answer, { discard: true }).pipe(Effect.provideService(SharedRuntime, { services, context, drivesRuns: false }))
    }),
  ).pipe(Effect.provide(boot.layer))
})

if (import.meta.main) program.pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
