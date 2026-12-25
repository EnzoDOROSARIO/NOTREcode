import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { CallerSession, type CallerSessionShape, type Invocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { processesPlugin } from '@notrecode/processes'
import { Effect, FileSystem } from 'effect'
import { terminalInput, terminalList, terminalOpen, terminalOperations, terminalRun } from '../src/contracts.ts'
import { terminalPlugin } from '../src/plugin.ts'
import { excerptLabel, excerptOf, maxExcerptChars, type SelectionSource } from '../src/ui/excerpt.ts'

/** A caller from another installation: a peer, never the owner. */
const peer: Invocation = { participant: { id: 'peer:a', kind: 'agent', installation: 'elsewhere' }, scope: {}, correlationId: 'test' }

/** Someone over a live connection who is not the owner, with a grant that names every terminal call: the owner check alone refuses. */
const connected = (participant: Participant): CallerSessionShape => ({
  source: {},
  connection: {},
  check: () => Effect.succeed({ owner: false, participant, scope: {}, grant: new Set(terminalOperations.map(operation => operation.id)) }),
})

describe('terminal', () => {
  it.effect('refuses every terminal call from a caller that is not the installation owner, before any shell starts', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
      const kernel = yield* makeKernel([processesPlugin({ home }), terminalPlugin()])
      const calls = [
        kernel.invoke(terminalOpen, { size: { cols: 80, rows: 24 } }),
        kernel.invoke(terminalList, {}),
        kernel.invoke(terminalInput, { name: 'terminal:here:p1', data: 'ls\r' }),
        kernel.invoke(terminalRun, { thread: 't1', text: 'ls' }),
      ]
      for (const call of calls) {
        const refused = yield* Effect.flip(call.pipe(withInvocation(peer)))
        assert.strictEqual(refused._tag, 'TerminalRefused')
      }
      // Refused before the processes plugin was asked: no supervisor was started for this home.
      assert.isFalse(yield* fs.exists(`${home}/processes/supervisor.json`))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses every terminal call from a guest and from a paired device that is not the owner, before any shell starts', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
      const kernel = yield* makeKernel([processesPlugin({ home }), terminalPlugin()])
      const callers: ReadonlyArray<Participant> = [
        { id: 'guest:alice', kind: 'human' },
        { id: 'device:phone', kind: 'human' },
      ]
      for (const participant of callers) {
        const calls = [
          kernel.invoke(terminalOpen, { size: { cols: 80, rows: 24 } }),
          kernel.invoke(terminalList, {}),
          kernel.invoke(terminalInput, { name: 'terminal:here:p1', data: 'ls\r' }),
          kernel.invoke(terminalRun, { thread: 't1', text: 'ls' }),
          kernel.invoke(terminalRun, { thread: 't1', text: 'ls', open: ['p1'] }),
        ]
        for (const call of calls) {
          const refused = yield* call.pipe(
            withInvocation({ participant, scope: {}, correlationId: 'test' }),
            Effect.provideService(CallerSession, connected(participant)),
            Effect.flip,
          )
          assert.strictEqual(refused._tag, 'TerminalRefused', participant.id)
        }
      }
      assert.isFalse(yield* fs.exists(`${home}/processes/supervisor.json`))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('names a selection by its 1-based lines, drops the row a drag ends on at column 0, and bounds a long one', () => {
    const source = (text: string, start: { x: number; y: number }, end: { x: number; y: number }): SelectionSource => ({
      hasSelection: () => true,
      getSelection: () => text,
      getSelectionPosition: () => ({ start, end }),
    })
    const one = excerptOf(source('  ok 42   \n', { x: 0, y: 2 }, { x: 0, y: 3 }))
    assert.deepStrictEqual(one, { text: '  ok 42', firstLine: 3, lastLine: 3 })
    assert.strictEqual(one === undefined ? '' : excerptLabel(one), 'Terminal 3')
    const range = excerptOf(source('a\nb', { x: 2, y: 0 }, { x: 1, y: 1 }))
    assert.strictEqual(range === undefined ? '' : excerptLabel(range), 'Terminal 1-2')
    const long = excerptOf(source('x'.repeat(maxExcerptChars + 10), { x: 0, y: 0 }, { x: 5, y: 0 }))
    assert.strictEqual(long?.text.length, maxExcerptChars)
    assert.isTrue(long?.text.endsWith('…'))
    assert.isUndefined(excerptOf(source('   \n  ', { x: 0, y: 0 }, { x: 3, y: 1 })))
    assert.isUndefined(excerptOf({ hasSelection: () => false, getSelection: () => '', getSelectionPosition: () => undefined }))
  })
})
