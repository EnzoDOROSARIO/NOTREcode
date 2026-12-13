import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schedule, Schema } from 'effect'
import { Scratch } from '../src/scratch/instance.ts'

/**
 * The scratch entry boots the real web dev entry, and its agent must drive the same tool path a `notre serve` agent does:
 * a scripted `shell.run` turn used to be refused as an unknown tool, because the dev agent named only the demo tools,
 * and fs/shell are Internal exposures (absent from the default catalog too). This drives the scratch kernel the way the
 * page does (`threads.create`, `messages.send`, `agent.run`, `runs.approve`) and reads the file the command wrote.
 */

const turns = [
  { toolCalls: [{ id: 'call-1', name: 'shell_run', params: { command: "printf 'scratch tools ok\\n' > tool.txt" } }] },
  { text: ['The scripted shell tool ran.'] },
]

const Answered = Schema.Struct({ recorded: Schema.Boolean })
const Created = Schema.Struct({ id: Schema.String })
const Started = Schema.Struct({ runId: Schema.String })

/** A project folder and a turns file inside a temp dir, removed with the test's scope. */
const fixtures = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.realPath(yield* fs.makeTempDirectory({ prefix: 'notrecode-scratch-tools-' }))
  yield* Effect.addFinalizer(() => fs.remove(root, { recursive: true }).pipe(Effect.ignore))
  const project = path.join(root, 'project')
  const turnsFile = path.join(root, 'turns.json')
  yield* fs.makeDirectory(project, { recursive: true })
  yield* fs.writeFileString(turnsFile, `${JSON.stringify(turns, null, 2)}\n`)

  return { project, turnsFile, tool: path.join(project, 'tool.txt') }
})

/** One `POST /invoke/<operation>` as the page's participant: the transport channel the web shell itself uses. */
const invoke = (options: { readonly http: string; readonly token: string; readonly operation: string; readonly input: unknown }) =>
  Effect.promise(async () => {
    const response = await fetch(`${options.http}/invoke/${options.operation}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(options.input),
    })
    if (response.status !== 200) throw new Error(`${options.operation} answered HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`)
    const body: unknown = await response.json()
    return body
  })

const decodeOr = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, value: unknown, what: string) =>
  Effect.gen(function* () {
    const decoded = Schema.decodeUnknownOption(schema)(value)
    if (decoded._tag === 'None') return yield* Effect.die(`${what} did not return the shape this test reads`)

    return decoded.value
  })

describe('scratch entry: the real tools', () => {
  it.live(
    'a scripted shell tool call on the scratch kernel runs and writes its file',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const { project, turnsFile, tool } = yield* fixtures
          const state = yield* Scratch.up({ evidence: undefined, readyTimeoutMs: 180_000, turns: turnsFile, project })
          yield* Effect.addFinalizer(() => Scratch.down({ dir: state.dir, dryRun: false }).pipe(Effect.ignore))
          // The token the dev entry prints into the page's meta tags: the participant the page itself calls as.
          const html = yield* Effect.promise(() => fetch(state.url).then(response => response.text()))
          const token = /name="notrecode-token" content="([^"]+)"/u.exec(html)?.[1]
          if (token === undefined) return yield* Effect.die(`the scratch page at ${state.url} carries no notrecode-token meta tag`)
          const http = state.wsUrl.replace(/^ws/u, 'http')
          const thread = yield* decodeOr(
            Created,
            yield* invoke({ http, token, operation: 'threads.create', input: { title: 'scripted shell turn', project } }),
            'threads.create',
          )
          yield* invoke({ http, token, operation: 'messages.send', input: { thread: thread.id, parts: [{ _tag: 'Text', text: 'run the shell tool' }] } })
          const run = yield* decodeOr(Started, yield* invoke({ http, token, operation: 'agent.run', input: { threadId: thread.id, wait: true } }), 'agent.run')
          // shell.run is a mutation and the dev entry keeps `approvals.mode: ask`: the turn parks until a person answers.
          const answered = yield* decodeOr(Answered, yield* invoke({ http, token, operation: 'runs.approve', input: { runId: run.runId } }), 'runs.approve')
          expect(answered.recorded).toBe(true)
          const written = yield* Effect.gen(function* () {
            if (yield* fs.exists(tool)) return yield* fs.readFileString(tool)
            return yield* Effect.fail('the shell tool has not written tool.txt yet' as const)
          }).pipe(
            Effect.retry(Schedule.spaced('200 millis')),
            Effect.timeoutOption('20 seconds'),
            Effect.map(option => (option._tag === 'Some' ? option.value : undefined)),
          )
          expect(written).toBe('scratch tools ok\n')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // Justified: one real dev process (Vite + kernel) and one scripted turn.
    180_000,
  )
})
