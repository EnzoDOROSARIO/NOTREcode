import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { RuntimeLocations } from '@notrecode/runtime-contracts/profile'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path, Queue, Stream } from 'effect'
import { workstreamAsksCapture, workstreamAsksWatch } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * A page keeps "no such ask" for ten minutes, so it has to hear of an ask that is saved meanwhile, whoever saves it: a
 * capture on this server, or another process or a landing that writes the plan files.
 */
const planned = ['---', 'work: workstream', 'id: ws102030', '---', '# Asks', '', '- [ ] Files: reveal in Finder ^aaaa0001 state:open', ''].join('\n')

/** An installation with one plan file, on the real file system; `watched` holds each folder a watcher was opened on. */
const withInstallation = <A, E, R>(
  use: (scratch: { readonly root: string; readonly plan: string; readonly watched: ReadonlyArray<string> }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    const home = yield* fs.makeTempDirectoryScoped()
    const plan = path.join(root, 'plans', 'work', 'asks.md')
    yield* fs.makeDirectory(path.dirname(plan), { recursive: true })
    yield* fs.writeFileString(plan, planned)
    const watched: Array<string> = []
    const counted = FileSystem.FileSystem.of({
      ...fs,
      watch: (folder, options) =>
        Stream.unwrap(
          Effect.sync(() => {
            watched.push(folder)

            return fs.watch(folder, options)
          }),
        ),
    })

    return yield* use({ root, plan, watched }).pipe(
      Effect.provide(SqlitePlatform.node({ filename: path.join(home, 'workstream.db') })),
      Effect.provideService(RuntimeLocations, { home, dataDir: path.join(home, 'data'), project: root }),
      Effect.provideService(FileSystem.FileSystem, counted),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('workstream.asks.watch', () => {
  // The real clock: the file system tells of an edit when it does, and the burst it belongs to ends on a timer.
  it.live('says the ids there are, then each ask a capture or an edit of a plan adds', () =>
    withInstallation(({ root, plan }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const kernel = yield* makeKernel([workstreamPlugin()])
        const seen = yield* Queue.unbounded<ReadonlyArray<string>>()
        const page = kernel.stream(workstreamAsksWatch, { root }).pipe(Stream.runForEach(({ ids }) => Queue.offer(seen, ids)))
        yield* Effect.forkScoped(page)
        assert.deepStrictEqual(yield* Queue.take(seen), ['aaaa0001'])

        const { written } = yield* kernel.invoke(workstreamAsksCapture, { root, messages: [{ seq: 1, text: 'Make the terminal start faster' }], apply: true })
        const captured = written[0]?.id ?? ''
        assert.sameMembers([...(yield* Queue.take(seen))], ['aaaa0001', captured])

        yield* fs.writeFileString(plan, `${planned}- [ ] Show the queue in the rail ^aaaa0002 state:open\n`)
        assert.sameMembers([...(yield* Queue.take(seen))], ['aaaa0001', 'aaaa0002', captured])

        // A second page starts from the ids of now, not from the first page's beginning.
        const late = yield* kernel.stream(workstreamAsksWatch, { root }).pipe(Stream.take(1), Stream.runCollect)
        assert.sameMembers([...(late[0]?.ids ?? [])], ['aaaa0001', 'aaaa0002', captured])
      }),
    ),
  )

  // One read is every work file (111 files, 6.1 MB on 2026-12-24), and only the watchers start one: one set, one read.
  it.live('watches and reads the files once however many pages follow them', () =>
    withInstallation(({ root, plan, watched }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const kernel = yield* makeKernel([workstreamPlugin()])
        const pages = yield* Effect.forEach([1, 2, 3], () => Queue.unbounded<ReadonlyArray<string>>())
        for (const seen of pages) {
          yield* Effect.forkScoped(kernel.stream(workstreamAsksWatch, { root }).pipe(Stream.runForEach(({ ids }) => Queue.offer(seen, ids))))
          assert.deepStrictEqual(yield* Queue.take(seen), ['aaaa0001'])
        }
        yield* fs.writeFileString(plan, `${planned}- [ ] Show the queue in the rail ^aaaa0002 state:open\n`)
        for (const seen of pages) assert.sameMembers([...(yield* Queue.take(seen))], ['aaaa0001', 'aaaa0002'])

        assert.strictEqual(watched.length, 2, 'the plans and the captured asks, once each')
      }),
    ),
  )
})
