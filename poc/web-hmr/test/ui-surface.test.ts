import { assert, describe, it } from '@effect/vitest'
import { Module, Surface } from 'foldkit-surface'
import { App, uiModule } from '../src/web/main.ts'

describe('UI contribution Surfaces', () => {
  it('the shell and the thread-list contribution declare only known Model paths and Messages', () => {
    assert.deepStrictEqual(Module.validate(uiModule), [])
  })

  it('a contribution declared against another application is refused', () => {
    const Other = Surface.application({ Model: App.Model, Message: App.Message })
    const foreign = Other.surface('ThreadList', { model: ({ model }) => ({ threadList: model.threadList }) })
    const rules = Module.validate(Module.add(uiModule, foreign)).map(finding => finding.rule)
    assert.include(rules, 'foreign-contract')
  })
})
