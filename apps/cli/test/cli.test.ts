import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema, type Scope } from 'effect'
import { runCliIn, scratch } from './harness.ts'

/** In-process CLI run on the real Node platform; a scoped test for its temp directories, no error left untyped. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const Listed = Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String }))

const Created = Schema.Struct({ id: Schema.String, createdBy: Schema.Struct({ id: Schema.String, kind: Schema.String }) })

describe('ops', () => {
  live(
    'lists the operation registry, including the capabilities it does not load',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['ops', '--json'] })
        assert.isTrue(result.success)
        const listed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Listed))(result.output.trim())
        const ids = listed.map(operation => operation.id)
        for (const id of [
          'runtime.info',
          'threads.create',
          'runs.start',
          'models.invoke',
          'models.list',
          'fs.read',
          'fs.edit',
          'shell.run',
          'memory.note',
          'memory.search',
          'agent.run',
          'agents.list',
          'workspaces.create',
          'instructions.resolve',
          'approvals.getMode',
        ])
          assert.include(ids, id, `ops should list ${id}`)
        assert.isTrue(
          listed.every(
            operation => operation.kind === 'query' || operation.kind === 'mutation' || operation.kind === 'subscription' || operation.kind === 'stream',
          ),
        )
      }),
    10_000,
  )

  live(
    'does not read a model script: a broken MAOCODE_SCRIPTED_MODEL cannot affect it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['ops', '--json'],
          env: { MAOCODE_SCRIPTED_MODEL: dirs.file('missing-turns.json') },
        })
        assert.isTrue(result.success, 'ops boots a bare kernel and never loads the scripted provider')
        assert.include(result.output, '"id": "agent.run"')
      }),
    10_000,
  )

  live(
    'prints a tab-separated line per operation without --json',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['ops'] })
        assert.isTrue(result.success)
        const lines = result.output.trim().split('\n')
        assert.isTrue(lines.length > 20)
        assert.isTrue(lines.every(line => line.split('\t').length === 3))
      }),
    10_000,
  )
})

describe('op run', () => {
  live(
    'rejects a malformed JSON payload with a hint',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['op', 'run', 'threads.create', 'not json'] })
        assert.isFalse(result.success)
        assert.include(result.failure?.message ?? '', 'not JSON')
        assert.include(result.failure?.hint ?? '', 'JSON argument')
      }),
    10_000,
  )

  live(
    'rejects input that does not match the operation schema, naming the input schema',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['op', 'run', 'threads.create', '{"nope":1}'] })
        assert.isFalse(result.success)
        assert.include(result.failure?.message ?? '', 'invalid input for threads.create')
        assert.include(result.failure?.hint ?? '', 'threads.create input schema')
      }),
    10_000,
  )

  live(
    'runs local calls as the participant configured in the installation',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeFile(`${dirs.home}/config.json`, JSON.stringify({ participant: { id: 'me', kind: 'human' } }))
        const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['op', 'run', 'threads.create', '{"title":"who am i"}'] })
        assert.isTrue(result.success, result.output)
        const created = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(result.output.trim())
        assert.deepStrictEqual(created.createdBy, { id: 'me', kind: 'human' }, 'provenance is the configured identity, not the default local human')
      }),
    10_000,
  )

  live(
    'calls a unary operation and prints its encoded output',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['op', 'run', 'threads.create', '{"title":"from op run"}'] })
        assert.isTrue(result.success)
        assert.include(result.output, '"title": "from op run"')
      }),
    10_000,
  )
})

describe('threads', () => {
  live(
    'creates a thread and lists it, then shows it with its messages',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const created = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'new', 'fix login'] })
        assert.isTrue(created.success)
        const [id] = created.output.trim().split('\n')
        assert.isString(id)
        assert.include(created.output, 'fix login')

        const listed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'list'] })
        assert.isTrue(listed.success)
        assert.include(listed.output, id ?? 'missing id')
        assert.include(listed.output, 'fix login')

        const shown = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'show', id ?? ''] })
        assert.isTrue(shown.success)
        assert.include(shown.output, 'fix login')
        assert.include(shown.output, 'no messages yet.')
      }),
    10_000,
  )

  live(
    'an unknown thread id fails with a recovery hint',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'show', 'nope'] })
        assert.isFalse(result.success)
        assert.include(result.failure?.hint ?? '', 'threads.list')
      }),
    10_000,
  )
})

describe('memory', () => {
  live(
    'stores a note and finds it again',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const noted = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['memory', 'note', 'SQLite migrations are owned per plugin', '--tags', 'storage'],
        })
        assert.isTrue(noted.success)
        assert.include(noted.output, 'SQLite migrations are owned per plugin')
        const found = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['memory', 'search', 'migrations'] })
        assert.isTrue(found.success)
        assert.include(found.output, 'SQLite migrations are owned per plugin')
      }),
    10_000,
  )
})
