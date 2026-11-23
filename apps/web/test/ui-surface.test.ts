import { assert, describe, it } from '@effect/vitest'
import { Module, Surface } from 'foldkit-surface'
import { App, uiModule } from '../src/web/main.ts'

describe('web UI contributions', () => {
  it('every Surface names only known Model paths and Messages', () => {
    assert.deepStrictEqual(Module.validate(uiModule), [])
  })

  it('a contribution built against another application is refused', () => {
    const Other = Surface.application({ Model: App.Model, Message: App.Message })
    const foreign = Other.surface('ThreadList', { model: ({ model }) => ({ threadList: model.threadList }) })
    const rules = Module.validate(Module.add(uiModule, foreign)).map(finding => finding.rule)
    assert.include(rules, 'foreign-contract')
  })

  it('the shell Surface projects its own fields', () => {
    const model = {
      connection: '',
      status: 'connected',
      generation: 2,
      changes: 'plugin-host',
      runControl: { runId: '', state: '', reason: '', pendingApproval: null, error: '' },
      threadView: {
        threadId: 't1',
        title: 'Fix login',
        messages: [],
        draft: '',
        streaming: '',
        runId: '',
        busy: false,
        error: '',
      },
      threadList: { draft: '', threads: [], error: '' },
      plugins: { entries: [], restoreFiles: false, generation: 2, changed: [], lastOutcome: null, error: '' },
      usage: { byThread: [], byModel: [], error: '' },
    } satisfies typeof App.Model.Type
    assert.deepStrictEqual(Surface.read(App.surface('Shell', { model: ({ model: root }) => ({ status: root.status }) }), model), {
      status: 'connected',
    })
  })
})
