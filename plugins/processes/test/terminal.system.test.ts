import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { processesInput, processesList, processesResize, processesStart, processesStop } from '../src/contracts.ts'
import { installation, kernelWith, shutdown, waitForLog } from './harness.ts'

/**
 * A system test: the pty lives in the detached supervisor, so only a real supervisor proves keys reach the shell, the
 * size reaches its terminal, and the record says it is a terminal.
 */
describe('a process on a terminal', () => {
  it.live(
    'runs a shell on a pty that reads typed keys, answers a resize and stops like any process',
    () =>
      Effect.gen(function* () {
        const { home, path } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const started = yield* kernel.invoke(processesStart, {
              name: 'shell',
              command: 'PS1="$ " exec /bin/sh',
              cwd: path.dirname(home),
              terminal: { cols: 100, rows: 30 },
            })
            assert.isTrue(started.terminal)
            assert.strictEqual(started.status, 'running')

            yield* kernel.invoke(processesInput, { name: 'shell', data: 'stty size; echo "ok $((40+2))"\r' })
            assert.isTrue(yield* waitForLog(kernel, 'shell', 'ok 42'), 'the shell ran the typed line')
            assert.isTrue(yield* waitForLog(kernel, 'shell', '30 100'), 'the shell saw the size it was started with')

            yield* kernel.invoke(processesResize, { name: 'shell', size: { cols: 120, rows: 40 } })
            yield* kernel.invoke(processesInput, { name: 'shell', data: 'stty size\r' })
            assert.isTrue(yield* waitForLog(kernel, 'shell', '40 120'), 'the shell saw the new size')

            const listed = (yield* kernel.invoke(processesList, {})).find(record => record.name === 'shell')
            assert.isTrue(listed?.terminal)
            const stopped = yield* kernel.invoke(processesStop, { name: 'shell' })
            assert.strictEqual(stopped.status, 'stopped')
            const refused = yield* Effect.flip(kernel.invoke(processesInput, { name: 'shell', data: 'ls\r' }))
            assert.strictEqual(refused._tag, 'ProcessNotFound')
          }),
          shutdown(kernel),
        )
      }),
    30_000,
  )
})
