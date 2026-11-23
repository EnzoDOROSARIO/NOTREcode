import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Effect } from 'effect'

export const journalWorker = fileURLToPath(new URL('../src/run-worker.ts', import.meta.url))
export const workflowWorker = fileURLToPath(new URL('../src/workflow-spike/workflow-worker.ts', import.meta.url))

export interface WorkerEvent {
  readonly type: string
  readonly [field: string]: unknown
}

export interface WorkerRun {
  readonly events: ReadonlyArray<WorkerEvent>
  readonly signal: NodeJS.Signals | null
  readonly code: number | null
}

/**
 * Runs the worker in a fresh Node process. With `killOn`, sends SIGKILL as soon as a matching event is
 * printed: no finalizers, no flush, the same as a crash.
 */
export const runWorker = (args: ReadonlyArray<string>, killOn?: (event: WorkerEvent) => boolean, worker = journalWorker) =>
  Effect.callback<WorkerRun>(resume => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', worker, ...args], { stdio: ['ignore', 'pipe', 'inherit'] })
    const events: Array<WorkerEvent> = []
    let buffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const event: WorkerEvent = JSON.parse(line)
        events.push(event)
        if (killOn?.(event)) child.kill('SIGKILL')
      }
    })
    child.on('exit', (code, signal) => resume(Effect.succeed({ events, signal, code })))
    return Effect.sync(() => child.kill('SIGKILL'))
  })

export const scratchDir = () => mkdtempSync(join(tmpdir(), 'maocode-durability-'))

export const fileLines = (path: string): ReadonlyArray<string> =>
  existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter(line => line.length > 0)
    : []
