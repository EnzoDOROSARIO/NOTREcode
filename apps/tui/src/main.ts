#!/usr/bin/env node
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeStdio from '@effect/platform-node/NodeStdio'
import * as NodeTerminal from '@effect/platform-node/NodeTerminal'
import { Host } from '@maocode/host'
import type { Connection } from '@maocode/sdk/client'
import { Console, Deferred, Effect, FileSystem, Layer, Path, Stdio, Stream } from 'effect'
import * as Terminal from 'effect/Terminal'
import { mouseEnabled, parseArguments, type TuiArguments, usage } from './arguments.ts'
import { FirstFrame } from './app/first-frame.ts'
import type { Model } from './app/model.ts'
import type { Frame } from './app/view.ts'
import { processInput } from './input/stdin.ts'
import { readMouseSetting } from './mouse-setting.ts'
import { type HotCandidate } from './hot/swap.ts'
import { hotSource } from './hot/vite-source.ts'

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
    const ready = yield* Deferred.make<void>()
    const timings: Record<string, number> = {}
    // Held for `remember` below: the cache is written from the loop's frame callback, which carries no requirements.
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const setting = options.mouse === undefined ? yield* readMouseSetting({ home: options.home, env }) : undefined
    const mouse = mouseEnabled({ flag: options.mouse, setting, env })
    // The first frame comes from the file the previous session left: one file read, then a paint. Nothing has loaded a
    // screen, a transport or a kernel, so the terminal shows the app instead of holding a blank screen.
    yield* FirstFrame.paint({
      home: options.home,
      env,
      color: options.color,
      mouse,
      channel: options.url === undefined ? 'local' : 'remote',
    })
    timings['firstFrameMs'] = performance.now()
    // The loop, its screens and the transport load after that frame: nothing they carry is needed to draw it.
    const connection = connectionFor(options)
    const { runTui } = yield* Effect.promise(() => import('./runtime.ts'))
    /** The thread list the cache holds now: what was last written, so the file is not rewritten on every frame. */
    let remembered: string | undefined
    const base = {
      connection,
      color: options.color,
      mouse,
      input: processInput,
      onFrame: (_frame: Frame, model: Model) =>
        Effect.gen(function* () {
          timings['firstFrameMs'] ??= performance.now()
          if (model.connection === 'connecting') return
          timings['connectedMs'] ??= performance.now()
          yield* Deferred.succeed(ready, undefined)
          // A connection that failed knows nothing about the threads: keeping the previous list beats erasing it.
          if (model.connection === 'failed') return
          const signature = model.threads.map(thread => `${thread.id}:${String(thread.updatedAt)}`).join(',')
          if (signature === remembered) return
          remembered = signature
          yield* FirstFrame.remember({ home: options.home, env, threads: model.threads }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          )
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
