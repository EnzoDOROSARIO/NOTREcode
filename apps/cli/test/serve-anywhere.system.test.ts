import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { builtCli, runNotre, spawnNode } from '@notrecode/cli-testing/served'
import { Effect, FileSystem, Option, Path, Ref, Schema, Stream } from 'effect'

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Read = Schema.fromJsonString(Schema.Struct({ content: Schema.String }))
const Ran = Schema.fromJsonString(Schema.Struct({ _tag: Schema.String, stdout: Schema.String }))

/** The built `notre serve`, started in the home folder with no project, and `notre ops run` against it as a person or as a thread's agent. */
const servedFromHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const folder = (prefix: string) => Effect.flatMap(fs.makeTempDirectoryScoped({ prefix }), fs.realPath)
  const home = yield* folder('serve-anywhere-home-')
  yield* fs.writeFileString(path.join(home, 'marker'), 'server start folder')
  const bundle = yield* builtCli
  const serve = yield* spawnNode({
    args: [bundle, 'serve', '--no-hot', '--port', '0'],
    cwd: home,
    env: { PATH: globalThis.process.env['PATH'] ?? '', HOME: home, NOTRECODE_HOME: home, NOTRECODE_OPEN: '0' },
  })
  const said = yield* Ref.make('')
  yield* serve.stderr.pipe(
    Stream.decodeText,
    Stream.runForEach(text => Ref.update(said, all => all + text)),
    Effect.forkScoped,
  )
  const line = yield* serve.stdout.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.filter(line => line.startsWith('http://')),
    Stream.runHead,
    Effect.timeout('60 seconds'),
  )
  if (Option.isNone(line)) return yield* Effect.die(new Error(`notre serve exited ${yield* serve.exitCode}: ${yield* Ref.get(said)}`))

  const call = (turn: Readonly<Record<string, string>>, operation: string, input: Schema.Json) =>
    runNotre({
      bundle,
      home,
      cwd: home,
      // A turn of another home is nobody here, so the one this suite itself may run in counts as a person.
      env: { NOTRE_HOME: path.join(home, 'elsewhere'), ...turn },
      args: ['ops', 'run', operation, JSON.stringify(input), '--remote-url', line.value],
    })
  const create = Effect.fn('thread create')(function* (input: { readonly title: string; readonly project?: string; readonly folder?: 'none' }) {
    const made = yield* call({}, 'threads.create', input)
    assert.strictEqual(made.code, 0, made.stderr)
    const thread = (yield* Schema.decodeUnknownEffect(Created)(made.stdout)).id
    const asAgent = (operation: string, tool: Schema.Json) =>
      call({ NOTRE_THREAD_ID: thread, NOTRE_AGENT_ID: 'agent:default', NOTRE_HOME: home }, operation, tool)
    // A new thread asks a person before a shell command, wherever the server started; then the person allows this one.
    const asked = yield* asAgent('shell.run', { command: 'pwd -P' })
    assert.notStrictEqual(asked.code, 0, asked.stdout)
    if (input.folder === undefined) assert.include(`${asked.stdout}${asked.stderr}`, 'needs approval')
    const allowed = yield* call({}, 'approvals.setMode', { level: 'thread', id: thread, mode: 'full-access' })
    assert.strictEqual(allowed.code, 0, allowed.stderr)

    return asAgent
  })

  return { create, folder, home }
})

describe('the built notre serve, started in the home folder', () => {
  it.live(
    "runs each thread's tools in its own project, keeps them inside it, and tells a thread without a folder what to do",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { create, folder, home } = yield* servedFromHome
        const projects = { alpha: yield* folder('serve-anywhere-alpha-'), beta: yield* folder('serve-anywhere-beta-') }
        yield* fs.writeFileString(path.join(projects.alpha, 'marker'), 'alpha')
        yield* fs.writeFileString(path.join(projects.beta, 'marker'), 'beta')
        const threads = {
          alpha: yield* create({ title: 'alpha', project: projects.alpha }),
          beta: yield* create({ title: 'beta', project: projects.beta }),
        }

        for (const name of ['alpha', 'beta'] as const) {
          const read = yield* threads[name]('fs.read', { path: 'marker' })
          assert.strictEqual(read.code, 0, read.stderr)
          assert.strictEqual((yield* Schema.decodeUnknownEffect(Read)(read.stdout)).content, `1: ${name}`)
          const ran = yield* threads[name]('shell.run', { command: 'pwd -P; cat marker' })
          assert.strictEqual(ran.code, 0, ran.stderr)
          assert.deepInclude(yield* Schema.decodeUnknownEffect(Ran)(ran.stdout), { _tag: 'Completed', stdout: `${projects[name]}\n${name}` })
        }

        // Neither the other thread's project nor the folder the server started in is open to a thread.
        for (const outside of [path.join(projects.beta, 'marker'), path.join(home, 'marker')]) {
          const read = yield* threads.alpha('fs.read', { path: outside })
          assert.notStrictEqual(read.code, 0, read.stdout)
          assert.include(`${read.stdout}${read.stderr}`, 'PathOutsideWorkspace')
          const written = yield* threads.alpha('fs.write', { path: outside, content: 'overwritten' })
          assert.notStrictEqual(written.code, 0, written.stdout)
          assert.include(`${written.stdout}${written.stderr}`, 'PathOutsideWorkspace')
        }
        const elsewhere = yield* threads.alpha('shell.run', { command: 'cat marker', cwd: home })
        assert.notStrictEqual(elsewhere.code, 0, elsewhere.stdout)
        assert.include(`${elsewhere.stdout}${elsewhere.stderr}`, 'PathOutsideWorkspace')

        const third = yield* create({ title: 'third', folder: 'none' })
        const calls: ReadonlyArray<readonly [string, Schema.Json]> = [
          ['fs.read', { path: 'marker' }],
          ['fs.write', { path: 'made', content: 'x' }],
          ['shell.run', { command: 'cat marker' }],
        ]
        for (const [operation, input] of calls) {
          const refused = yield* third(operation, input)
          const said = `${refused.stdout}${refused.stderr}`
          assert.notStrictEqual(refused.code, 0, said)
          assert.include(said, 'notre threads set-project', operation)
          assert.notInclude(said, 'server start folder')
        }
        assert.isFalse(yield* fs.exists(path.join(home, 'made')))
        assert.strictEqual(yield* fs.readFileString(path.join(home, 'marker')), 'server start folder')
        assert.strictEqual(yield* fs.readFileString(path.join(projects.beta, 'marker')), 'beta')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // The run's bundle (another file may be building it), a server and some twenty starts of the command.
    180_000,
  )
})
