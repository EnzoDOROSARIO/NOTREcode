import { type Process, processesFollow, processesList, processesLogs, processesRestart, processesStart, processesStop } from '@maocode/processes/contracts'
import { Effect, Stream } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render, renderElement } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** `processes.start` defaults `cwd` to the thread's workspace root, which tools-core (and workspace-jj) answer. */
const profile = { capabilities: ['tools', 'processes'] } as const

const processLine = (process: Process) =>
  `${process.name}\t${process.status}\t${process.pid ?? '-'}\t${formats.isoTime(process.updatedAt)}\t${process.command}${process.note === null ? '' : `\t${process.note}`}`

const list = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const processes = yield* kernel.invoke(processesList, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          processes,
          processes.length === 0
            ? out.line('no processes yet; `mao processes start <name> "<command>"` starts one.')
            : Effect.forEach(processes, process => out.line(processLine(process)), { discard: true }),
        )
      }),
    profile,
  )

export interface StartOptions {
  readonly name: string
  readonly command: string
  readonly cwd: string | undefined
}

const start = (options: StartOptions) =>
  withCliRuntime(
    ({ kernel, project }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const process = yield* kernel
          .invoke(processesStart, { name: options.name, command: options.command, cwd: options.cwd ?? project })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          process,
          Effect.gen(function* () {
            yield* out.line(processLine(process))
            yield* out.status(`logs: mao processes logs ${process.name} -f`)
          }),
        )
      }),
    profile,
  )

/** The last lines of a log, or with `--follow` the log as it grows until the process stops (JSONL events with --json). */
const logs = (options: { readonly name: string; readonly tail: number | undefined; readonly follow: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const tail = options.tail === undefined ? {} : { tail: options.tail }
        if (!options.follow) {
          const result = yield* kernel.invoke(processesLogs, { name: options.name, ...tail }).pipe(Effect.mapError(cliErrors.renderError))
          return yield* render(
            result,
            Effect.gen(function* () {
              if (result.truncated) yield* out.status('[older output is not shown]')
              yield* out.write(result.text)
              yield* out.status(`[${result.process.name}: ${result.process.status}]`)
            }),
          )
        }
        yield* kernel.stream(processesFollow, { name: options.name, ...tail }).pipe(
          Stream.runForEach(event =>
            renderElement(event, event._tag === 'Status' ? out.status(`[${event.process.name}: ${event.process.status}]`) : out.write(event.text)),
          ),
          Effect.mapError(cliErrors.renderError),
        )
      }),
    profile,
  )

const stop = (name: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const process = yield* kernel.invoke(processesStop, { name }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(process, out.line(processLine(process)))
      }),
    profile,
  )

const restart = (name: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const process = yield* kernel.invoke(processesRestart, { name }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(process, out.line(processLine(process)))
      }),
    profile,
  )

/** The process commands, grouped so the module has one export. */
export const processes = { list, logs, restart, start, stop }
