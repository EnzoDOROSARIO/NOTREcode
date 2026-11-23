import { type ChildProcess, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Effect } from 'effect'

const workerMain = fileURLToPath(new URL('./worker-main.ts', import.meta.url))

export interface WorkerProcess {
  readonly workerId: string
  readonly pid: number
  readonly kill: (signal: NodeJS.Signals) => Effect.Effect<void>
}

const exited = (child: ChildProcess) =>
  Effect.callback<void>(resume => {
    if (child.exitCode !== null || child.signalCode !== null) return resume(Effect.void)
    child.once('exit', () => resume(Effect.void))
  })

/** Starts `worker-main.ts` as a separate OS process (the same thing `<cli> worker join` would run on another machine). */
export const spawnWorkerProcess = (input: { readonly url: string; readonly token: string; readonly workerId: string; readonly homeDirectory: string }) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const child = spawn(process.execPath, [workerMain, '--url', input.url, '--id', input.workerId, '--home', input.homeDirectory], {
        env: { ...process.env, MAOCODE_ENROLLMENT_TOKEN: input.token },
        stdio: ['ignore', 'inherit', 'inherit'],
      })
      return child
    }),
    child =>
      Effect.suspend(() => {
        child.kill('SIGTERM')
        return exited(child)
      }),
  ).pipe(
    Effect.map((child): WorkerProcess => ({
      workerId: input.workerId,
      pid: child.pid ?? -1,
      kill: signal =>
        Effect.suspend(() => {
          child.kill(signal)
          return exited(child)
        }),
    })),
  )
