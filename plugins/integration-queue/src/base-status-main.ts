import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Array, Console, Effect, FileSystem, Option, Runtime, Schema, Stdio } from 'effect'
import { BaseStatusRules, makeBaseStatusStore } from './base-status.ts'

/**
 * `node plugins/integration-queue/src/base-status-main.ts <command> --dir <queue state folder> …` (refusal-drop C1): the
 * per-main-sha base status the hold reads. The consumer imports main-check's and the gates' known reds on its own; these
 * commands are for a writer that knows more (static diagnostics) and for people asking what main is:
 *
 *   status --sha SHA                                             green | red <ids, one per line> | unknown
 *   write --sha SHA --source gate|main-check [--complete]        add what a writer saw: --reds and --diagnostics name
 *         [--reds FILE] [--diagnostics FILE] [--map DIR]          files of one id per line, --map the test map folder
 *   import --known-reds FILE [--map DIR]                         a known-reds file, as the consumer imports it
 */

/** A command line this tool cannot read: exit 64, as the shell's usage errors. */
class BaseStatusUsage extends Schema.TaggedError<BaseStatusUsage>()('BaseStatusUsage', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 64
}

const usageHint = 'Run it with status, write or import, and --dir <queue state folder> (landq.conf state=).'

const flag = (args: ReadonlyArray<string>, name: string) => {
  const index = args.indexOf(`--${name}`)
  return index === -1 ? undefined : args[index + 1]
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const args = yield* (yield* Stdio.Stdio).args
  const command = args[0]
  const directory = flag(args, 'dir')
  if (directory === undefined || command === undefined) {
    return yield* new BaseStatusUsage({ message: 'usage: base-status-main.ts status|write|import --dir <folder> …', hint: usageHint })
  }
  const store = yield* makeBaseStatusStore({ directory })
  const lines = (file: string | undefined) =>
    file === undefined
      ? Effect.succeed<ReadonlyArray<string>>([])
      : Effect.map(fs.readFileString(file), text => Array.filter(text.split('\n'), line => line.trim() !== ''))
  const map = Option.fromNullishOr(flag(args, 'map'))

  if (command === 'status') {
    const sha = flag(args, 'sha')
    if (sha === undefined) return yield* new BaseStatusUsage({ message: 'usage: status --sha SHA', hint: usageHint })
    yield* Console.log(BaseStatusRules.answer(yield* store.read(sha)))
    return
  }
  if (command === 'write') {
    const sha = flag(args, 'sha')
    const source = flag(args, 'source')
    if (sha === undefined || (source !== 'gate' && source !== 'main-check')) {
      return yield* new BaseStatusUsage({ message: 'usage: write --sha SHA --source gate|main-check [--reds FILE] [--diagnostics FILE]', hint: usageHint })
    }
    const reds = yield* lines(flag(args, 'reds'))
    const written = yield* store.record({
      sha,
      source,
      complete: args.includes('--complete'),
      checked: Array.dedupe(reds.map(id => id.split(' > ')[0] ?? id)),
      reds,
      diagnostics: yield* lines(flag(args, 'diagnostics')),
      map,
    })
    yield* Console.log(`${written.sha} ${BaseStatusRules.answer(Option.some(written)).split('\n')[0] ?? ''}`)
    return
  }
  if (command !== 'import') return yield* new BaseStatusUsage({ message: `unknown command ${command} (status, write, import)`, hint: usageHint })
  const file = flag(args, 'known-reds')
  if (file === undefined) return yield* new BaseStatusUsage({ message: 'usage: import --known-reds FILE [--map DIR]', hint: usageHint })
  const imported = yield* store.importKnownReds(yield* fs.readFileString(file), map)
  yield* Console.log(
    Option.match(imported, {
      onNone: () => `no main line in ${file}`,
      onSome: record => `${record.sha} ${BaseStatusRules.answer(Option.some(record)).split('\n')[0] ?? ''}`,
    }),
  )
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
