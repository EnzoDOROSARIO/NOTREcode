import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Effect, Schema } from 'effect'
import { Invitation } from './contracts.ts'

const hostScript = fileURLToPath(new URL('./host-process.ts', import.meta.url))

/** Starts an installation in a separate node process; the scope kills it. Resolves with the invitation it printed. */
export const spawnHost = (options: { readonly databasePath: string; readonly grantee: string }) =>
  Effect.gen(function* () {
    const child = yield* Effect.acquireRelease(
      Effect.sync(() =>
        spawn(process.execPath, ['--no-warnings', hostScript, options.databasePath, options.grantee], { stdio: ['ignore', 'pipe', 'inherit'] }),
      ),
      process => Effect.sync(() => process.kill('SIGTERM')),
    )
    const line = yield* Effect.callback<string, Error>(resume => {
      let buffered = ''
      child.stdout.on('data', (chunk: Buffer) => {
        buffered += chunk.toString('utf8')
        const end = buffered.indexOf('\n')
        if (end >= 0) resume(Effect.succeed(buffered.slice(0, end)))
      })
      child.on('exit', code => resume(Effect.fail(new Error(`host process exited with ${code} before printing an invitation`))))
    })
    return { pid: child.pid ?? -1, invitation: yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Invitation))(line) }
  })
