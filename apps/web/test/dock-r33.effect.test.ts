// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { LayoutMessage } from '@maocode/docklayout'
import { Effect } from 'effect'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { appeared } from './fixtures/appeared.ts'
import { bootShell, until } from './fixtures/shell-root.ts'

/** Owner round 33: the dock's chrome in the shell (the right-panel toggle, status chips that open panels). */

const booted = bootShell()

describe('the shell dock chrome (owner round 33)', () => {
  it.effect('draws no right-panel toggle while nothing is docked on the right, and draws it once something is', () =>
    Effect.gen(function* () {
      const page = yield* booted
      yield* appeared(page.element, '#thread-menu')
      assert.isNull(page.element.querySelector('#right-panel-toggle'), 'an empty right dock offers a toggle that does nothing')
      page.root.send(
        ShellMessage.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'usage', params: {}, to: { _tag: 'Dock', side: 'right', index: 0 } }) }),
      )
      yield* until(page.element, () => page.element.querySelector('#right-panel-toggle') !== null)
    }).pipe(Effect.scoped),
  )
})
