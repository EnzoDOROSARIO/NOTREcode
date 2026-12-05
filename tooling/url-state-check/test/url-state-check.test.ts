import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { PageUrl } from '../../../apps/web/src/web/url-state.ts'
import { UrlStateCheck, type ViewFile } from '../main.ts'

/**
 * The check is the guard for golden rule 8 of "writing plugins": a view's shareable filter, sort and search live in the
 * address bar (`apps/web/src/web/url-state.ts`). The cases below are the two directions a guard can fail: it must pass on
 * this checkout's views, and it must catch a view that keeps one of those choices to itself.
 */

/** A view module as the check reads it: its path, which is what an exemption names, and its text. */
const view = (path: string, text: string): ViewFile => ({ path, text })

/** The parameters `url-state.ts` declares: what a view may name, and nothing else. */
const keys = ['q', 'sort', 'filter', 'boardFilter', 'settingsQ', 'configQ', 'pluginsQ', 'discover', 'trace', 'teamOwner', 'memoryQ', 'activitySince']

describe('a view keeps its shareable choices in the URL', () => {
  it.effect('every view module of this checkout does', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const files = yield* UrlStateCheck.read({ root })
      assert.isAbove(files.length, 0, 'the check read no view module, so it proves nothing')
      assert.deepStrictEqual(UrlStateCheck.findings({ files, keys: Object.keys(PageUrl.initial) }), [])
      // An exemption for a module that moved or went away would quietly cover nothing: it has to name a file here.
      const read = new Set(files.map(file => file.path))
      assert.deepStrictEqual(
        [...UrlStateCheck.outsideTheUrl.keys()].filter(file => !read.has(file)),
        [],
        'every exemption names a view module of this checkout',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('a view with a local `filter` and no URL key is a finding, naming the file, the field and the line', () => {
    const fixture = view(
      'apps/web/src/web/views/fixture-list-component.ts',
      [
        'const FixtureListDef = Html.component({',
        "  name: 'FixtureList',",
        '  model: Schema.Struct({',
        '    threads: Schema.Array(Thread),',
        '    filter: ThreadFilter,',
        '  }),',
        '})',
      ].join('\n'),
    )
    const findings = UrlStateCheck.findings({ files: [fixture], keys })
    assert.deepStrictEqual(
      findings.map(finding => [finding.rule, finding.name, finding.line]),
      [['unshared-choice', 'filter', 5]],
    )
    assert.include(findings[0]?.hint ?? '', 'PageUrl')
  })

  it('the same view once it reads and writes the URL is clean', () => {
    const fixture = view(
      'apps/web/src/web/views/fixture-list-component.ts',
      [
        'const FixtureListDef = Html.component({',
        "  name: 'FixtureList',",
        '  model: Schema.Struct({ filter: PageUrl.read().filter }),',
        "  update: { Filtered: $ => (PageUrl.write({ filter: 'unread' }), $.evolve({ filter: 'unread' })) },",
        '})',
      ].join('\n'),
    )
    assert.deepStrictEqual(UrlStateCheck.findings({ files: [fixture], keys }), [])
  })

  it('a plugin view counts too, and is clean once it declares its panel URL state or imports a module that does', () => {
    const local = view('plugins/runs/src/ui/runs.ts', 'const RunsModel = Schema.Struct({ query: Schema.String })')
    assert.deepStrictEqual(
      UrlStateCheck.findings({ files: [local], keys }).map(finding => [finding.path, finding.name]),
      [['plugins/runs/src/ui/runs.ts', 'query']],
    )
    assert.include(UrlStateCheck.findings({ files: [local], keys })[0]?.hint ?? '', 'PanelUrl')
    const declared = view(
      'plugins/runs/src/ui/runs.ts',
      "const url = PanelUrl.make({ plugin: 'runs', fields: { q: Schema.String }, defaults: { q: '' } })\nconst RunsModel = Schema.Struct({ query: Schema.String })",
    )
    assert.deepStrictEqual(UrlStateCheck.findings({ files: [declared], keys }), [])
    const seam = view('plugins/threads/src/ui/list-url.ts', "export const listUrl = PanelUrl.make({ plugin: 'threads', fields: {}, defaults: {} })")
    const list = view('plugins/threads/src/ui/thread-list.ts', "import { listUrl } from './list-url.ts'\nconst ListModel = Schema.Struct({ sort: ThreadSort })")
    assert.deepStrictEqual(UrlStateCheck.findings({ files: [seam, list], keys }), [])
    const byHand = view(
      'plugins/runs/src/ui/runs.ts',
      "globalThis.history.replaceState(null, '', `?p.runs.q=${q}`)\nconst RunsModel = Schema.Struct({ query: Schema.String })",
    )
    assert.deepStrictEqual(
      UrlStateCheck.findings({ files: [byHand], keys }).map(finding => finding.name),
      ['query'],
      'an address bar written by hand is not per-panel state',
    )
  })

  it('a search, a sort and an activity window count like a filter', () => {
    const fixture = (field: string) =>
      view('apps/web/src/web/views/fixture-component.ts', `const FixtureDef = Html.component({ model: Schema.Struct({ ${field}: Schema.String }) })`)
    for (const field of ['search', 'q', 'sort', 'query', 'since', 'level', 'kindsFilter'])
      assert.deepStrictEqual(
        UrlStateCheck.findings({ files: [fixture(field)], keys }).map(finding => finding.name),
        [field],
        `a local \`${field}\` is a shareable choice the URL should carry`,
      )
  })

  it('an exemption names a module and says why it stays out of the URL', () => {
    const fixture = view('apps/web/src/web/views/palette.ts', 'const PaletteState = Schema.Struct({ query: Schema.String })')
    assert.deepStrictEqual(UrlStateCheck.findings({ files: [fixture], keys }), [])
    const elsewhere = view('apps/web/src/web/views/elsewhere.ts', 'const ElsewhereState = Schema.Struct({ query: Schema.String })')
    assert.deepStrictEqual(
      UrlStateCheck.findings({ files: [elsewhere], keys }).map(finding => finding.name),
      ['query'],
      'the exemption is the path, not the field',
    )
  })

  it('a parameter a view writes that `url-state.ts` does not declare is a finding', () => {
    const fixture = view('apps/web/src/web/views/fixture-component.ts', "PageUrl.write({ boardFiltr: 'attention' })")
    assert.deepStrictEqual(
      UrlStateCheck.findings({ files: [fixture], keys }).map(finding => [finding.rule, finding.name]),
      [['unknown-parameter', 'boardFiltr']],
    )
    const known = view('apps/web/src/web/views/fixture-component.ts', "PageUrl.write({ boardFilter: 'attention' }, 'push')\nPageUrl.read().boardFilter")
    assert.deepStrictEqual(UrlStateCheck.findings({ files: [known], keys }), [])
  })
})
