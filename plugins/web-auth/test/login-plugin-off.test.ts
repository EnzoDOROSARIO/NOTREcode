import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { disabledPluginServing, type ServingPlugin } from '../src/web/plugin-off.ts'

const summary = (id: string, status: string, exposes: ReadonlyArray<string>): ServingPlugin => ({ id, status, exposes })

describe('the sign-in page with the UI operations unserved', () => {
  it('names the turned-off plugin that serves ui.contributions, so the page says `notre plugins enable docklayout`', () => {
    const plugins = [summary('threads', 'enabled', ['threads.*']), summary('docklayout', 'disabled', ['docklayout.*', 'ui.*'])]
    assert.deepStrictEqual(disabledPluginServing({ plugins, operationId: 'ui.contributions' }), Option.some('docklayout'))
  })

  it('names nobody when the plugin serving it is on: the refusal is then server.expose', () => {
    const plugins = [summary('docklayout', 'enabled', ['docklayout.*', 'ui.*'])]
    assert.isTrue(Option.isNone(disabledPluginServing({ plugins, operationId: 'ui.contributions' })))
  })
})
