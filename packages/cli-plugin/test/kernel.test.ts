import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, Exit, FileSystem, Layer, Path, Ref, Schema, type Scope, Stdio, Stream, Terminal } from 'effect'
import { runContribution } from '../../../apps/cli/src/contributed-runtime.ts'
import { stdioOutput } from '../../../apps/cli/src/output.ts'
import { defineCliCommand } from '../src/index.ts'
import { cliKernel } from '../src/kernel.ts'

/**
 * The one profile fact a command cannot ask an operation for: the kernel it runs in. A command that serves another
 * program over its own stdio (`mao acp`, `mao mcp serve`) posts its calls from that program's loop, so it needs this
 * process's kernel, this process's project and this process's participant — not a caller, which may point at a server.
 *
 * `CliKernel` is that seam, and `runContribution` is the one place that can know whether it booted a profile here: the
 * fixture below is a contributed command, booted through the real dispatcher, which reads the seam and asks the kernel
 * for `runtime.info` — the operation that describes the profile it is booted in.
 */

/** What the fixture saw: the seam's three fields, and what the kernel itself says about them. */
interface Seen {
  readonly project: string
  readonly participant: unknown
  readonly home: string
  readonly reportedProject: string | null
  readonly reportedParticipant: unknown
}

const Reported = Schema.Struct({
  home: Schema.String,
  project: Schema.NullOr(Schema.String),
  participant: Schema.Struct({ id: Schema.String, kind: Schema.String }),
})

/** A contributed command that reads this process's kernel, as an in-process server command does. */
const fixture = (seen: Ref.Ref<Seen | undefined>) =>
  defineCliCommand({
    args: Schema.Struct({}),
    flags: Schema.Struct({}),
    run: () =>
      Effect.gen(function* () {
        const { kernel, project, participant } = yield* cliKernel
        const info = yield* kernel.invokeEncoded('runtime.info', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Reported)))
        yield* Ref.set(seen, { project, participant, home: info.home, reportedProject: info.project, reportedParticipant: info.participant })
      }),
  })

/** What `start.ts` provides a command, over a fresh home and project. */
const environment = (dirs: { readonly home: string; readonly project: string }) =>
  Layer.mergeAll(
    NodeServices.layer,
    ConfigProvider.layer(
      ConfigProvider.fromEnv({ env: { HOME: dirs.home, MAOCODE_HOME: dirs.home, MAOCODE_PROJECT: dirs.project, MAOCODE_SHARED_SERVER: 'off' } }),
    ),
    stdioOutput.pipe(Layer.provideMerge(Stdio.layerTest({ stdin: Stream.empty }))),
    Layer.succeed(
      Terminal.Terminal,
      Terminal.make({
        columns: Effect.succeed(80),
        rows: Effect.succeed(24),
        size: Effect.die('not a terminal'),
        readInput: Effect.die('not a terminal'),
        readLine: Effect.die('not a terminal'),
        display: () => Effect.void,
      }),
    ),
  )

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-cli-kernel-' })
  const dirs = { home: path.join(root, 'home'), project: path.join(root, 'project') }
  yield* fs.makeDirectory(dirs.home, { recursive: true })
  yield* fs.makeDirectory(dirs.project, { recursive: true })
  return dirs
})

/** Each test boots a whole profile in-process (config, storage, the kernel), which is real work on a loaded machine. */
const live = (name: string, test: (dirs: { readonly home: string; readonly project: string }) => Effect.Effect<void, never, Scope.Scope>) =>
  it.live(
    name,
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* test(dirs).pipe(Effect.provide(environment(dirs)))
        }),
      ),
    30_000,
  )

describe('the kernel a contribution runs in', () => {
  live('a contributed command boots here, so it reads this process’s kernel, project and participant', dirs =>
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen | undefined>(undefined)
      yield* runContribution({
        command: fixture(seen),
        input: { args: {}, flags: {}, usage: 'mao fixture' },
        target: { _tag: 'Local' },
        entry: { plugin: 'fixture', capabilities: [] },
      })
      const found = yield* Ref.get(seen)
      assert.isDefined(found)
      // The kernel is this boot's: the operation it answers describes this scratch installation.
      assert.strictEqual(found.home, dirs.home, 'the seam’s kernel is the profile that booted here')
      assert.strictEqual(found.project, dirs.project, 'the seam names the project this boot resolved')
      assert.deepStrictEqual(found.participant, found.reportedParticipant, 'and the participant this process’s calls run as')
    }),
  )

  live('a command that declared `--remote` gets no kernel here, and its hint says which flag to drop', () =>
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen | undefined>(undefined)
      const outcome = yield* Effect.exit(
        runContribution({
          command: fixture(seen),
          input: { args: {}, flags: {}, usage: 'mao fixture' },
          target: { _tag: 'Remote', url: 'http://127.0.0.1:9' },
          entry: { plugin: 'fixture', capabilities: [] },
        }),
      )
      assert.isTrue(Exit.isFailure(outcome), 'reading the seam over --remote fails instead of handing out a kernel')
      const error = Exit.isFailure(outcome) ? outcome.cause : undefined
      const rendered = String(error)
      assert.include(rendered, 'this command runs only in this process — drop --remote')
      // Nothing ran: the command never reached its own work.
      assert.isUndefined(yield* Ref.get(seen))
    }),
  )
})
