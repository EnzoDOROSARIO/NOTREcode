import { processesFollow, processesLogs } from '@maocode/processes/contracts'
import { Effect, Stream } from 'effect'
import { withCaller } from '../caller.ts'
import { Output, render, renderElement } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

/** `processes.start` defaults `cwd` to the thread's workspace root, which tools-core (and workspace-jj) answer. */
const profile = { capabilities: ['tools', 'processes'] } as const

/** The last lines of a log, or with `--follow` the log as it grows until the process stops (JSONL events with --json). */
const logs = (options: { readonly name: string; readonly tail: number | undefined; readonly follow: boolean; readonly target: RemoteTarget }) =>
  withCaller(options.target, profile, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const tail = options.tail === undefined ? {} : { tail: options.tail }
      if (!options.follow) {
        const result = yield* caller.invoke(processesLogs, { name: options.name, ...tail })
        return yield* render(
          result,
          Effect.gen(function* () {
            if (result.truncated) yield* out.status('[older output is not shown]')
            yield* out.write(result.text)
            yield* out.status(`[${result.process.name}: ${result.process.status}]`)
          }),
        )
      }
      yield* caller
        .stream(processesFollow, { name: options.name, ...tail })
        .pipe(
          Stream.runForEach(event =>
            renderElement(event, event._tag === 'Status' ? out.status(`[${event.process.name}: ${event.process.status}]`) : out.write(event.text)),
          ),
        )
    }),
  )

/** The process commands, grouped so the module has one export. */
export const processes = { logs }
