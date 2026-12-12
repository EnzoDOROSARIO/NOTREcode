import { assert, describe, it } from '@effect/vitest'
import type { PluginSummary } from '@notrecode/runtime/plugin-switch-contracts'
import { Option } from 'effect'
import { disabledPluginServing } from '../src/web/login/plugin-off.ts'

const summary = (id: string, status: PluginSummary['status'], exposes: ReadonlyArray<string>): PluginSummary => ({
  id,
  name: id,
  description: '',
  kind: 'builtin',
  status,
  version: null,
  source: 'builtin',
  exposes,
  calls: [],
  permissions: [],
  missing: [],
  placement: 'local',
  configurable: false,
  area: null,
  icon: null,
  screenshots: 0,
  core: false,
  hosts: [],
  tags: [],
  onboarding: 0,
  diagnostics: [],
})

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
