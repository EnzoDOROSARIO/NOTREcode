#!/usr/bin/env node
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeStdio from '@effect/platform-node/NodeStdio'
import * as NodeTerminal from '@effect/platform-node/NodeTerminal'
import { Host } from '@maocode/host'
import type { Connection } from '@maocode/sdk/client'
import { Console, Deferred, Effect, Layer, Stdio, Stream } from 'effect'
import * as Terminal from 'effect/Terminal'
import { mouseEnabled, parseArguments, type TuiArguments, usage } from './arguments.ts'
import type { Model } from './app/model.ts'
import type { Frame } from './app/view.ts'
import { processInput } from './input/stdin.ts'
import { readMouseSetting } from './mouse-setting.ts'
import { type HotCandidate } from './hot/swap.ts'
import { hotSource } from './hot/vite-source.ts'
import { runTui } from './runtime.ts'

/**
 * A connection whose target loads on the first call. The first frame draws before the runtime (or the socket) exists,
 * so startup feels instant; `@maocode/sdk`'s local runtime is imported only when it is used.
 */
const lazyConnection = (channel: 'local' | 'remote', load: () => Promise<Connection>): Connection => {
  const loaded = Effect.runSync(Effect.cached(Effect.promise(load)))
  return {
    channel,
    participant: Effect.flatMap(loaded, connection => connection.participant),
    invoke: (operation, input) => Effect.flatMap(loaded, connection => connection.invoke(operation, input)),
    stream: (operation, input) => Stream.unwrap(Effect.map(loaded, connection => connection.stream(operation, input))),
    invokeEncoded: (operationId, input) => Effect.flatMap(loaded, connection => connection.invokeEncoded(operationId, input)),
    streamEncoded: (operationId, input) => Stream.unwrap(Effect.map(loaded, connection => connection.streamEncoded(operationId, input))),
    close: Effect.flatMap(loaded, connection => connection.close),
  }
}

const connectionFor = (options: TuiArguments): Connection => {
  const url = options.url
  if (url !== undefined)
    return lazyConnection('remote', () =>
      import('@maocode/sdk/client')
        .then(sdk => sdk.connect(url, { token: options.token ?? '', client: { kind: 'tui', name: 'mao tui' } }))
        .then(client => client.effect),
    )
  const local: { home?: string; project?: string } = {}
  if (options.home !== undefined) local.home = options.home
  if (options.project !== undefined) local.project = options.project
  // The `config` built-in, so Settings › Profile is a palette row and switching applies live here too.
  return lazyConnection('local', () => import('@maocode/sdk').then(sdk => sdk.localConnection({ ...local, config: true })))
}

const run = (options: TuiArguments, env: Readonly<Record<string, string | undefined>>) =>
  Effect.gen(function* () {
    const connection = connectionFor(options)
    const ready = yield* Deferred.make<void>()
    const timings: Record<string, number> = {}
    const setting = options.mouse === undefined ? yield* readMouseSetting({ home: options.home, env }) : undefined
    const base = {
      connection,
      color: options.color,
      mouse: mouseEnabled({ flag: options.mouse, setting, env }),
      input: processInput,
      onFrame: (_frame: Frame, model: Model) =>
        Effect.gen(function* () {
          timings['firstFrameMs'] ??= performance.now()
          if (model.connection === 'connecting') return
          timings['connectedMs'] ??= performance.now()
          yield* Deferred.succeed(ready, undefined)
        }),
    }
    const draw = (hot: Stream.Stream<HotCandidate> | undefined) => runTui(hot === undefined ? base : { ...base, hot })
    // `--hot` serves this checkout's screen modules: the Vite server lives as long as the loop, so the loop owns the scope.
    const tui =
      options.hot === true
        ? Effect.scoped(
            Effect.gen(function* () {
              const hot = yield* hotSource()
              return yield* draw(hot)
            }),
          ).pipe(Effect.catchTag('HotSourceFailed', failure => Console.error(`${failure.message}\n${failure.hint}`)))
        : draw(undefined)
    if (!options.measure) return yield* tui.pipe(Effect.ensuring(connection.close))
    // `--measure`: start, draw until connected, leave, and report how long each took (bench/startup.ts reads it).
    yield* Effect.raceFirst(tui, Deferred.await(ready)).pipe(Effect.ensuring(connection.close))
    yield* Console.error(JSON.stringify(timings))
  })

const program = Effect.gen(function* () {
  const host = yield* Host
  const env = yield* host.env
  const parsed = parseArguments(yield* (yield* Stdio.Stdio).args, env)
  if (parsed._tag === 'Help') return yield* Console.log(usage)
  if (parsed._tag === 'Invalid') {
    yield* Console.error(`${parsed.message}\n\n${usage}`)
    return yield* host.setExitCode(2)
  }
  return yield* run(parsed.options, env)
})

// Esc, Ctrl+C and Ctrl+D are keys the TUI handles, so the terminal's input never ends on them.
const terminalLayer = Layer.effect(
  Terminal.Terminal,
  NodeTerminal.make(() => false),
)
NodeRuntime.runMain(program.pipe(Effect.provide(Layer.mergeAll(terminalLayer, NodeStdio.layer, NodeFileSystem.layer, NodePath.layer))))
