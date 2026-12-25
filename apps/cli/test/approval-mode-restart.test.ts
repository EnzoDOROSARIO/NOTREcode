import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { distributionBuiltins, local } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, type Schema } from 'effect'
import { capabilities, cliBuiltins } from '../src/profile.ts'

/**
 * A mode a person chose holds until a person changes it: the server restarts several times a day and applies a changed
 * setting without one. Each `boot` is the CLI's own plugin set started again on the same home, over the same files.
 */
const builtinPlugins = await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer)))
const builtins = cliBuiltins({ enabled: new Set(capabilities), scripted: undefined, autoWorkspace: false })(builtinPlugins)

const boot = (where: { readonly home: string; readonly project: string }) =>
  local({ project: where.project, builtins: () => builtins, pluginLoad: 'off', eventsBackend: 'in-process' }).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: where.home } }))),
  )

const person = { id: 'alice', kind: 'human' } as const
const agent = { id: 'agent:default', kind: 'agent', onBehalfOf: person } as const

/** What the scenes do in one run of the server. */
const calls = (kernel: typeof Kernel.Service, project: string) => {
  const byPerson = (op: string, input: Schema.Json) =>
    Effect.map(kernel.invokeEncoded(op, input).pipe(withInvocation({ participant: person, scope: { project }, correlationId: 'restart-person' })), Object)

  return {
    byPerson,
    thread: (title: string) => Effect.map(byPerson('threads.create', { title, project }), made => String(made.id)),
    mode: (thread: string) => byPerson('approvals.getMode', { thread, project }),
    /** Its folder does not exist, so a command nobody is asked for starts nothing that outlives the scene. */
    asked: (thread: string) =>
      Effect.map(
        Effect.exit(
          kernel
            .invokeEncoded('processes.start', { name: 'probe', command: 'true', cwd: `${project}/absent` })
            .pipe(withInvocation({ participant: agent, scope: { thread, project }, correlationId: 'restart-agent' })),
        ),
        exit => JSON.stringify(exit).includes('ApprovalRequired'),
      ),
    /** Any changed setting starts the plugins again inside the running server. */
    reload: byPerson('config.set', { key: 'tools.shellMaxBackgroundJobs', value: 8, scope: 'installation' }),
  }
}

/** A home that asks for nothing, and each run of the server on it. */
const scene = <A, E>(
  body: (run: <B, F>(during: (on: ReturnType<typeof calls>) => Effect.Effect<B, F>) => Effect.Effect<B, F>, project: string) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'approval-restart-' })
    const project = yield* Effect.flatMap(fs.makeTempDirectoryScoped({ prefix: 'approval-restart-project-' }), fs.realPath)
    yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ approvals: { mode: 'full-access' } }))

    return yield* body(
      during => Effect.flatMap(Kernel, kernel => during(calls(kernel, project))).pipe(Effect.provide(boot({ home, project })), Effect.orDie),
      project,
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('a mode a person chose', () => {
  it.live(
    'for a thread is still asked for after a settings change and after a restart, until a person clears it',
    () =>
      scene(run =>
        Effect.gen(function* () {
          const thread = yield* run(on =>
            Effect.gen(function* () {
              const made = yield* on.thread('ask me')
              assert.isFalse(yield* on.asked(made), 'the scene: nobody is asked before')
              yield* on.byPerson('approvals.setMode', { level: 'thread', id: made, mode: 'ask' })
              assert.isTrue(yield* on.asked(made), 'at once')
              yield* on.reload
              assert.isTrue(yield* on.asked(made), 'after a settings change')

              return made
            }),
          )
          yield* run(on =>
            Effect.gen(function* () {
              assert.isTrue(yield* on.asked(thread), 'after a restart')
              assert.deepStrictEqual(yield* on.mode(thread), { mode: 'ask', source: 'thread' })
              yield* on.byPerson('approvals.setMode', { level: 'thread', id: thread, mode: null })
              assert.isFalse(yield* on.asked(thread), 'cleared')
            }),
          )
          yield* run(on => Effect.map(on.asked(thread), asked => assert.isFalse(asked, 'cleared stays cleared')))
        }),
      ),
    // The whole plugin set starts three times.
    90_000,
  )

  it.live(
    'for a project is still asked for after a settings change and after a restart, until a person clears it',
    () =>
      scene((run, project) =>
        Effect.gen(function* () {
          const thread = yield* run(on =>
            Effect.gen(function* () {
              const made = yield* on.thread('ask me here')
              yield* on.byPerson('approvals.setMode', { level: 'project', id: project, mode: 'ask' })
              assert.isTrue(yield* on.asked(made), 'at once')
              yield* on.reload
              assert.isTrue(yield* on.asked(made), 'after a settings change')

              return made
            }),
          )
          yield* run(on =>
            Effect.gen(function* () {
              assert.isTrue(yield* on.asked(thread), 'after a restart')
              assert.deepStrictEqual(yield* on.mode(thread), { mode: 'ask', source: 'project' })
              yield* on.byPerson('approvals.setMode', { level: 'project', id: project, mode: null })
              assert.isFalse(yield* on.asked(thread), 'cleared')
            }),
          )
          yield* run(on => Effect.map(on.asked(thread), asked => assert.isFalse(asked, 'cleared stays cleared')))
        }),
      ),
    // The whole plugin set starts three times.
    90_000,
  )
})
