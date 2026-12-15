import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Option, Path, Stream } from 'effect'
import { MODEL_VERSION } from '../src/app/model-version.ts'
import { publish, subscribe, type Published } from '../src/hot/channel.ts'
import { candidate } from '../src/hot/entry.ts'
import type { HotCandidate } from '../src/hot/swap.ts'
import { hotSource } from '../src/hot/vite-source.ts'

/**
 * A fixture application root, never a repo source: `--hot` serves whatever root it is given, and a test that edited
 * `apps/tui/src` would fight the editor of whoever runs it. The published `modelVersion` is the fixture's own version
 * number, so a candidate proves which code it came from.
 */
const Channel = `import type { Published } from './entry.ts'

const listeners = new Set<(published: Published) => void>()

export const subscribe = (listener: (published: Published) => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const publish = (published: Published) => {
  for (const listener of listeners) listener(published)
}
`

const Entry = `import { publish, type Published } from './channel.ts'
import { version } from './title.ts'

export const candidate = (): Published => ({
  step: model => ({ model, commands: [] }),
  view: () => ({ screen: {}, hits: [], cursor: null }),
  modelVersion: version,
})

if (import.meta.hot !== undefined) {
  import.meta.hot.accept(updated => {
    if (updated !== undefined) publish(updated.candidate())
  })
}
`

const Notes = `export const notes = 'a file no served module imports'
`

const versionSource = (version: number) => `export const version = ${String(version)}\n`

/** The fixture root: a served module set that publishes its own version, and a file outside the graph. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-tui-hot-' })
  const hot = path.join(root, 'hot')
  yield* fs.makeDirectory(hot, { recursive: true })
  yield* Effect.forEach(
    [
      [path.join(hot, 'channel.ts'), Channel],
      [path.join(hot, 'entry.ts'), Entry],
      [path.join(hot, 'title.ts'), versionSource(1)],
      [path.join(root, 'notes.ts'), Notes],
    ] as const,
    ([file, text]) => fs.writeFileString(file, text),
    { discard: true },
  )

  return { root, hot, path, fs }
})

describe('notre tui --hot: the module source', () => {
  it('the entry offers the code it serves to every channel subscriber, and an unsubscribed sink hears nothing', () => {
    const heard: Array<Published> = []
    const stop = subscribe(published => heard.push(published))
    publish(candidate())
    stop()
    publish(candidate())
    assert.strictEqual(heard.length, 1, 'the sink that unsubscribed stops hearing candidates')
    assert.strictEqual(heard[0]?.modelVersion, MODEL_VERSION, 'the candidate carries the model version this code reads')
  })

  it.live(
    'saving a served module publishes a candidate named after the file, and a file nothing imports publishes none',
    () =>
      Effect.gen(function* () {
        const app = yield* fixture
        const candidates = yield* hotSource({ root: app.root, entry: app.path.join('hot', 'entry.ts') })
        const next = () => Stream.take(candidates, 1).pipe(Stream.runHead)

        // Nothing imports notes.ts: Vite re-evaluates no served module, so no candidate arrives.
        yield* app.fs.writeFileString(app.path.join(app.root, 'notes.ts'), `${Notes}\n`)
        assert.isTrue(Option.isNone(yield* next().pipe(Effect.timeoutOption('2 seconds'))), 'a file outside the served graph publishes no candidate')

        yield* app.fs.writeFileString(app.path.join(app.hot, 'title.ts'), versionSource(2))
        const published = yield* next().pipe(Effect.timeoutOption('20 seconds'))
        assert.isTrue(Option.isSome(published), 'saving a served module publishes a candidate')
        const candidate: HotCandidate = Option.getOrThrow(Option.flatten(published))
        assert.strictEqual(candidate.modelVersion, 2, 'the candidate is the code the save produced, not the module it replaced')
        assert.include(candidate.label, 'title.ts', 'the candidate names the file a person saved')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Starts a Vite server, imports the fixture through its module runner, then waits for a watcher event.
    60_000,
  )

  it.live(
    'a root without the entry file is refused with the command that would work',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-tui-hot-empty-' })
        const refused = yield* Effect.flip(hotSource({ root }))
        assert.include(refused.message, 'does not have', 'the refusal says what is missing')
        assert.include(refused.hint, '--hot', 'the hint names the flag and where it works')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Reads two paths: no Vite server starts.
    10_000,
  )
})
