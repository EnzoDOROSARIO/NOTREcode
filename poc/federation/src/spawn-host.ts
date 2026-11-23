import { Effect, Path, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { Invitation } from './contracts.ts'

/** Starts an installation in a separate node process; the scope sends it SIGTERM and waits for it to exit. Resolves with the invitation it printed. */
export const spawnHost = Effect.fn('host spawn')(function* (options: { readonly databasePath: string; readonly grantee: string }) {
  const path = yield* Path.Path
  const hostScript = yield* path.fromFileUrl(new URL('./host-process.ts', import.meta.url))
  const child = yield* ChildProcess.make(process.execPath, ['--no-warnings', hostScript, options.databasePath, options.grantee], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const line = yield* child.stdout.pipe(Stream.decodeText, Stream.splitLines, Stream.runHead)
  if (line._tag === 'None') return yield* Effect.fail(new Error(`host process exited with ${yield* child.exitCode} before printing an invitation`))
  return { pid: Number(child.pid), invitation: yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Invitation))(line.value) }
})
