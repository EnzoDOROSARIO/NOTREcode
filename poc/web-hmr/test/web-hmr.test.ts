import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { editUntilVisible, inputValue, openSession, pageMarker, platform, setPageMarker, text } from './dev-session.ts'

describe('Foldkit web plugin with hot reload of UI and server plugins', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a server plugin edit restarts the live subscription on the same socket without a page reload; UI and bundle edits keep the Model',
      () =>
        Effect.gen(function* () {
          const { paths, page, pageErrors, kernelSockets, stats } = yield* openSession

          // Server plugin edit: a new kernel generation, the subscription restarts, the page and socket stay.
          yield* setPageMarker(page, 'before-server-edit')
          yield* editUntilVisible({
            page,
            file: paths.pluginFile,
            from: "const prefix = '#'",
            to: "const prefix = '[v2]'",
            selector: '#threads',
            expected: '[v2] alpha',
          })
          assert.strictEqual(yield* pageMarker(page), 'before-server-edit', 'no page reload')
          assert.strictEqual(kernelSockets.length, 1, 'the browser opened one kernel WebSocket')
          assert.strictEqual((yield* stats).connectionsOpened, 1, 'the server accepted one connection: no reconnect')
          // An editor save can fire the watcher twice past the debounce under load, so the count is a floor; the socket identity is the claim.
          const connection = yield* text(page, '#connection')
          assert.match(connection, /^connection c1 · generation \d+$/)
          assert.isAtLeast(Number(connection.split('generation ')[1]), 3)

          // UI edit: the Foldkit Vite plugin reloads the page and restores the Model, so the unsent draft survives.
          yield* Effect.promise(() => page.fill('#draft', 'unsent draft'))
          yield* editUntilVisible({ page, file: paths.headingFile, from: "['Threads']", to: "['Threads (1)']", selector: '#heading', expected: 'Threads (1)' })
          assert.strictEqual(yield* inputValue(page, '#draft'), 'unsent draft', 'the draft survived the reload')
          assert.isUndefined(yield* pageMarker(page), 'a UI edit is a full page reload')
          assert.include(yield* text(page, '#threads'), '[v2] alpha', 'threads come back from the server after the reload')

          // Bundled contribution edit: the thread-list Bundle's module reloads the same way, and its slice of the Model survives.
          yield* editUntilVisible({
            page,
            file: paths.threadListFile,
            from: "const submitLabel = 'New thread'",
            to: "const submitLabel = 'Start thread'",
            selector: '#new-thread',
            expected: 'Start thread',
          })
          assert.strictEqual(yield* inputValue(page, '#draft'), 'unsent draft', 'the draft survived the bundle reload')
          assert.include(yield* text(page, '#threads'), '[v2] alpha', 'threads come back after the bundle reload')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one Node dev process (Vite + kernel), one Chromium boot and a 270-module page load, then three edit→visible cycles
      // (two of them full page reloads). ~2 s at load average 15; every wait is on a DOM or READY signal, so the limit is only a deadline.
      10_000,
    )
  })
})
