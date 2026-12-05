import { assert, describe, it } from '@effect/vitest'
import type { PluginSummary } from '@maocode/plugin-manager/contracts'
import { PluginGroups } from '../src/web/plugin-groups.ts'
import { PageUrl } from '../src/web/url-state.ts'

const plugin = (id: string, extra: Partial<PluginSummary> = {}): PluginSummary => ({
  id,
  name: id,
  description: `${id} does a thing`,
  kind: 'builtin',
  status: 'enabled',
  version: '1.0.0',
  source: 'builtin',
  exposes: [],
  calls: [],
  permissions: [],
  missing: [],
  placement: 'local',
  configurable: false,
  area: 'general',
  icon: null,
  screenshots: 0,
  core: false,
  hosts: [],
  onboarding: 0,
  diagnostics: [],
  ...extra,
})

const fixture = [
  plugin('threads'),
  plugin('inbox', { status: 'disabled' }),
  plugin('budgets', { area: 'advanced', status: 'failed', diagnostics: ['budgets is enabled but serves nothing'] }),
  plugin('usage', { area: 'data' }),
  plugin('greeter', { kind: 'installed', source: '/tmp/greeter', area: null, onboarding: 1 }),
  plugin('plugin-manager', { area: 'plugins', core: true }),
]

const all = { query: '', origin: 'all', status: 'all' } as const

describe('the Plugins list grouped by area (dshfiles plugins page, VS Code @installed @disabled)', () => {
  it('groups by the Settings headings in their order, with on/total per heading; no area reads as Plugins', () => {
    assert.deepStrictEqual(
      PluginGroups.group(fixture).map(group => [group.title, `${group.on}/${group.total}`, group.plugins.map(each => each.id)]),
      [
        ['General', '1/2', ['threads', 'inbox']],
        ['Data', '1/1', ['usage']],
        ['Advanced', '1/1', ['budgets']],
        ['Plugins', '2/2', ['greeter', 'plugin-manager']],
      ],
    )
  })

  it('filters by origin and by status; attention is failed, missing a requirement or setup pending', () => {
    const ids = (filter: Parameters<typeof PluginGroups.visible>[1]) => PluginGroups.visible(fixture, filter).map(each => each.id)
    assert.deepStrictEqual(ids({ ...all, origin: 'installed' }), ['greeter'])
    assert.deepStrictEqual(ids({ ...all, origin: 'builtin', status: 'off' }), ['inbox'])
    assert.deepStrictEqual(ids({ ...all, status: 'attention' }), ['budgets', 'greeter'])
    assert.deepStrictEqual(ids({ ...all, status: 'on', query: 'thing thr' }), ['threads'])
  })

  it('counts each status segment under the origin and the search, so a count says what a click shows', () => {
    assert.deepStrictEqual(PluginGroups.counts(fixture, { ...all, origin: 'builtin' }), { all: 5, on: 4, off: 1, attention: 1 })
  })

  it('round-trips the two filters through the URL, and a bad value reads as the default', () => {
    const state = PageUrl.decode(PageUrl.patch('?settings=plugins', { pluginsFrom: 'installed', pluginsStatus: 'attention' }))
    assert.strictEqual(state.pluginsFrom, 'installed')
    assert.strictEqual(state.pluginsStatus, 'attention')
    const bad = PageUrl.decode('?pluginsFrom=store&pluginsStatus=maybe')
    assert.strictEqual(bad.pluginsFrom, 'all')
    assert.strictEqual(bad.pluginsStatus, 'all')
  })
})
