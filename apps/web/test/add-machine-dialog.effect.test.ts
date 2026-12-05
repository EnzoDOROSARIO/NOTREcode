import { Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { AddMachineDialogNoDeps, AddMachineEvents, AddMachineMessage, Pair, Test } from '../src/web/views/add-machine-dialog.ts'

/**
 * Add a machine… as data (`views/add-machine-dialog.ts`): the address is tested first (`servers.check`, nothing spent),
 * the test names the pairing, a bare address asks for the one-time code, and pairing (`servers.add`) hands the page the
 * machine's name. The operations themselves are `plugins/web-app/test/servers-pairing.test.ts`.
 */
describe('Add a machine…', () => {
  const link = 'http://box.tail1234.ts.net:7340/#login=abcdefghijklmnopqrstu'

  it.effect('a pasted pairing link is tested, named after its host and paired without asking for a code', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(AddMachineDialogNoDeps, { id: 'machine' })
      s.send(AddMachineMessage.TypedAddress({ value: link }))
      s.send(AddMachineMessage.PressedTest()).expectExact(Test.make({ url: link }))
      s.resolve(Test, AddMachineMessage.Tested({ result: { url: 'http://box.tail1234.ts.net:7340', code: true, name: 'box' }, error: '' }))
      assert.strictEqual(s.model.name, 'box')
      s.send(AddMachineMessage.PressedPair()).expectExact(Pair.make({ name: 'box', url: link, code: '' }))
      s.resolve(Pair, AddMachineMessage.Paired({ name: 'box', error: '' })).emitted(AddMachineEvents.Closed({ name: 'box' }))
    }),
  )

  it.effect('a bare address asks for its one-time code; a refused test or pairing stays open with the reason', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(AddMachineDialogNoDeps, { id: 'machine' })
      s.send(AddMachineMessage.TypedAddress({ value: 'http://box:9' }))
      s.send(AddMachineMessage.PressedTest()).expectExact(Test.make({ url: 'http://box:9' }))
      s.resolve(Test, AddMachineMessage.Tested({ result: null, error: 'WebServerFailure: could not reach http://box:9' }))
      assert.include(s.model.error, 'could not reach')
      s.send(AddMachineMessage.TypedAddress({ value: 'http://box:7340' }))
      s.send(AddMachineMessage.PressedTest()).expectExact(Test.make({ url: 'http://box:7340' }))
      s.resolve(Test, AddMachineMessage.Tested({ result: { url: 'http://box:7340', code: false, name: 'box' }, error: '' }))
      s.send(AddMachineMessage.PressedPair()).expectNone()
      assert.include(s.model.error, 'one-time code')
      s.send(AddMachineMessage.TypedCode({ value: 'spent-code' }))
      s.send(AddMachineMessage.TypedName({ value: 'studio' }))
      s.send(AddMachineMessage.PressedPair()).expectExact(Pair.make({ name: 'studio', url: 'http://box:7340', code: 'spent-code' }))
      s.resolve(Pair, AddMachineMessage.Paired({ name: '', error: 'WebServerFailure: refused the code' }))
      assert.include(s.model.error, 'refused the code')
      s.send(AddMachineMessage.PressedClose()).emitted(AddMachineEvents.Closed({ name: '' }))
    }),
  )
})
