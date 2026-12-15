// A formatter that trims trailing whitespace and ends the file with one newline; failure and sleep come from env.
// Imports effect subpaths, not the package indexes, so each spawn stays cheap.
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'

const file = process.argv[2]
if (!file) {
  process.stderr.write('no file argument\n')
  process.exit(2)
}
const sleep = Number(process.env.TINY_FORMAT_SLEEP_MS ?? '0')
// oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- a fake slow formatter process; the caller's timeout is what is tested
if (sleep > 0) await new Promise(resolve => setTimeout(resolve, sleep))
if (process.env.TINY_FORMAT_FAIL === '1') {
  process.stderr.write('tiny formatter refused this file\n')
  process.exit(3)
}
await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file)
    yield* fs.writeFileString(file, text.replace(/[ \t]+$/gmu, '').replace(/\n*$/u, '\n'))
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)
