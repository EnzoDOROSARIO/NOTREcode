import * as NodeServices from '@effect/platform-node/NodeServices'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Invocation } from '@notrecode/kernel/invocation'
import { invoke } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { activity, runKind } from '@notrecode/runs'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'

/** A fresh installation home and project directory; `variables` are the only environment the runtime sees. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-runtime-' })
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(project, { recursive: true })

  const writeJson = (file: string, value: Schema.Json) =>
    Effect.andThen(fs.makeDirectory(path.dirname(file), { recursive: true }), fs.writeFileString(file, JSON.stringify(value)))
  return {
    home,
    project,
    installationFile: path.join(home, 'config.json'),
    projectFile: path.join(project, '.notrecode', 'config.json'),
    writeJson,
    writeText: (file: string, text: string) => Effect.andThen(fs.makeDirectory(path.dirname(file), { recursive: true }), fs.writeFileString(file, text)),
  }
})

/**
 * The toolchain the doctor's `tools` check reads, as fixtures in front of the host's `PATH` until the scope closes: `pnpm`
 * prints the pinned release, `git` and `jj` answer `--version` at their floors and hand any other call to the host's own.
 * Without it a check whose `worst` the test pins reads the machine running it (this Mac's `pnpm` prints 12.0.0 outside a
 * project, a nix lander's 12.9.0). Node stays the host's: it runs the test.
 */
export const toolchainOnPath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-doctor-tools-' })
  const hostPath = process.env.PATH ?? ''
  const onHost = (tool: string) =>
    Effect.findFirst(
      hostPath.split(':').filter(directory => directory.length > 0),
      directory => fs.exists(path.join(directory, tool)).pipe(Effect.orElseSucceed(() => false)),
    ).pipe(Effect.map(found => Option.getOrNull(Option.map(found, directory => path.join(directory, tool)))))
  const stub = (tool: string, banner: string) =>
    Effect.gen(function* () {
      const host = yield* onHost(tool)
      const rest = host === null ? 'exit 127' : `exec "${host}" "$@"`
      yield* fs.writeFileString(path.join(bin, tool), `#!/bin/sh\nif [ "$1" = --version ]; then echo '${banner}'; exit 0; fi\n${rest}\n`)
      yield* fs.chmod(path.join(bin, tool), 0o755)
    })
  yield* stub('pnpm', '12.23.0')
  yield* stub('git', 'git version 2.45.0')
  yield* stub('jj', 'jj 0.46.0')
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      process.env.PATH = `${bin}:${hostPath}`
    }),
    () =>
      Effect.sync(() => {
        process.env.PATH = hostPath
      }),
  )
})

export const environment = (variables: Record<string, string>) =>
  Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: variables })))

export const platform = NodeServices.layer

const Text = Schema.Struct({ text: Schema.String })

export const fixtureStep = defineOperation({
  id: 'fixture.step',
  kind: 'mutation',
  description: 'Upper-cases a text; a test can hold it open. Runs only when the user asked.',
  input: Text,
  output: Text,
})

/**
 * Run kind `fixture.shout`: one journaled `fixture.step` per word. `hold` runs before the step for the word `hold`, so a
 * test can stop a run mid-flight; `executed` sees every step that really ran (not replayed); `capture` sees the
 * invocation each step ran under (provenance of the recovering process, for example).
 */
export const shoutPlugin = (options: {
  readonly hold: Effect.Effect<void>
  readonly executed: (word: string) => Effect.Effect<void>
  readonly capture?: (invocation: Invocation, word: string) => Effect.Effect<void>
}) =>
  definePlugin({
    id: 'fixture-shout',
    version: '1.0.0',
    operations: [fixtureStep],
    setup: Effect.succeed([
      contribute(fixtureStep).impl({
        name: 'upper',
        run: input =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            if (input.text === 'hold') yield* options.hold
            yield* options.executed(input.text)
            if (options.capture !== undefined) yield* options.capture(invocation, input.text)

            return { text: input.text.toUpperCase() }
          }),
      }),
      ...runKind({
        kind: 'fixture.shout',
        description: 'Upper-cases words, one activity each.',
        input: Schema.Struct({ words: Schema.Array(Schema.String) }),
        output: Schema.Struct({ shouted: Schema.Array(Schema.String) }),
        run: input =>
          Effect.map(
            Effect.forEach(input.words, word => activity(`word:${word}`, invoke(fixtureStep, { text: word }), { output: Text })),
            results => ({ shouted: results.map(result => result.text) }),
          ),
      }),
    ]),
  })
