// Edit → visible latency for the three reload paths, plus boot phases and the README screenshots.
// Run: node poc/web-hmr/bench/hmr-latency.ts [--runs 3]
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { Console, Effect } from 'effect'
import { editUntilVisible, openSession, platform } from '../test/dev-session.ts'

const editsPerPath = 3
const runs = Number(process.argv[process.argv.indexOf('--runs') + 1] || 1)
const median = (values: ReadonlyArray<number>) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN
const rounded = (values: ReadonlyArray<number>) => values.map(Math.round)

const run = (index: number) =>
  Effect.gen(function* () {
    const started = performance.now()
    const { paths, page, stats } = yield* openSession
    const bootMillis = performance.now() - started
    const screenshot = (name: string) => (index === 0 ? Effect.promise(() => page.screenshot({ path: paths.artifact(name), fullPage: true })) : Effect.void)
    yield* screenshot('01-initial.png')

    const labels = Array.from({ length: editsPerPath }, (_, edit) => edit + 1)
    const server = yield* Effect.forEach(labels, edit =>
      editUntilVisible({
        page,
        file: paths.pluginFile,
        from: edit === 1 ? "const prefix = '#'" : `const prefix = '[v${edit}]'`,
        to: `const prefix = '[v${edit + 1}]'`,
        selector: '#threads',
        expected: `[v${edit + 1}] alpha`,
      }),
    )
    yield* screenshot('02-after-server-plugin-edit.png')
    yield* Effect.promise(() => page.fill('#draft', 'unsent draft'))
    const ui = yield* Effect.forEach(labels, edit =>
      editUntilVisible({
        page,
        file: paths.headingFile,
        from: edit === 1 ? "['Threads']" : `['Threads (${edit - 1})']`,
        to: `['Threads (${edit})']`,
        selector: '#heading',
        expected: `Threads (${edit})`,
      }),
    )
    yield* screenshot('03-after-ui-edit.png')
    const bundle = yield* Effect.forEach(labels, edit =>
      editUntilVisible({
        page,
        file: paths.threadListFile,
        from: edit === 1 ? "const submitLabel = 'New thread'" : `const submitLabel = 'Start thread ${edit - 1}'`,
        to: `const submitLabel = 'Start thread ${edit}'`,
        selector: '#new-thread',
        expected: `Start thread ${edit}`,
      }),
    )
    yield* Console.log(
      JSON.stringify({
        run: index + 1,
        bootToFirstThreadMillis: Math.round(bootMillis),
        serverEditToVisibleMillis: rounded(server),
        serverMedian: Math.round(median(server)),
        uiEditToVisibleMillis: rounded(ui),
        uiMedian: Math.round(median(ui)),
        bundleEditToVisibleMillis: rounded(bundle),
        bundleMedian: Math.round(median(bundle)),
        kernelReconnectsCausedByUiEdits: (yield* stats).connectionsOpened - 1,
      }),
    )
  }).pipe(Effect.scoped)

Effect.forEach(
  Array.from({ length: runs }, (_, index) => index),
  run,
  { discard: true },
).pipe(Effect.provide(platform), NodeRuntime.runMain)
