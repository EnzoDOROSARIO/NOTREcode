import { assert, describe, it } from '@effect/vitest'
import { UserProfileFile } from '@maocode/runtime'
import { Effect, Schema } from 'effect'
import { Catalog, type CatalogData, CatalogInvalid } from '../src/catalog.ts'
import { type BuilderState, type JsonValue, ProfileBuilder } from '../src/profile-builder.ts'

const { changes, emptyState, exportDocument, presetState, profileFile, setCommands, shareString, stateFromHash, stateFromSettings, stateToHash } =
  ProfileBuilder

const catalog: CatalogData = {
  plugins: [
    {
      id: 'backlog',
      description: 'Board.',
      version: null,
      enabledByDefault: false,
      permissions: ['net'],
      operations: [{ id: 'backlog.list', kind: 'query', description: 'Items | all.', destructive: false, readOnly: true, commands: ['mao backlog list'] }],
      settings: [
        {
          key: 'backlog.enabled',
          path: ['plugins', 'builtin', 'backlog', 'enabled'],
          description: 'Load it.',
          scopes: ['installation', 'project'],
          apply: 'live',
          secret: false,
          default: false,
          env: null,
          control: { _tag: 'Boolean' },
        },
        {
          key: 'backlog.reviewMode',
          path: ['plugins', 'builtin', 'backlog', 'config', 'reviewMode'],
          description: 'Review.',
          scopes: ['installation', 'project'],
          apply: 'live',
          secret: false,
          default: null,
          env: null,
          control: { _tag: 'Choice', choices: ['off', 'human'] },
        },
      ],
    },
    {
      id: 'goals',
      description: 'Goals.',
      version: '0.1.0',
      enabledByDefault: true,
      permissions: [],
      operations: [],
      settings: [
        {
          key: 'goals.defaultMaxRounds',
          path: ['plugins', 'builtin', 'goals', 'config', 'defaultMaxRounds'],
          description: 'Rounds.',
          scopes: ['installation', 'project'],
          apply: 'live',
          secret: false,
          default: null,
          env: null,
          control: { _tag: 'Number', integer: true, minimum: 1, maximum: 256 },
        },
        {
          key: 'goals.token',
          path: ['plugins', 'builtin', 'goals', 'config', 'token'],
          description: 'A secret.',
          scopes: ['installation'],
          apply: 'live',
          secret: true,
          default: null,
          env: null,
          control: { _tag: 'Json' },
        },
      ],
    },
  ],
  presets: [{ name: 'full', description: 'More.', enables: ['backlog'], disables: [] }],
}

const entry = (id: string, text: string) => Catalog.parseEntry({ id, text })

describe('catalog entries', () => {
  const goals = entry(
    'goals',
    '---\nreadme: plugins/goals/README.md\nscreenshots: a.png, b.png\nrecordings: apps/cli/artifacts/goals-session.txt\n---\n\nKeep going.\n\n## Use cases\n\n1. **Overnight**: it runs.\n\n## Key settings\n\n1. `goals.defaultMaxRounds`: rounds per goal.\n',
  )

  it('parses the front matter, the body and the key settings', () => {
    assert.notInstanceOf(goals, CatalogInvalid)
    if (goals instanceof CatalogInvalid) return
    assert.deepStrictEqual(goals.screenshots, ['a.png', 'b.png'])
    assert.deepStrictEqual(goals.recordings, ['apps/cli/artifacts/goals-session.txt'])
    assert.deepStrictEqual(goals.keySettings, [['goals.defaultMaxRounds', 'rounds per goal.']])
    assert.match(goals.body, /^Keep going\./u)
  })

  it('refuses a file without front matter or with an unknown key, naming the fix', () => {
    const bare = entry('x', 'no front matter')
    assert.instanceOf(bare, CatalogInvalid)
    const unknown = entry('x', '---\nreadme: a\ncolor: red\n---\n')
    assert.instanceOf(unknown, CatalogInvalid)
    assert.include(unknown instanceof CatalogInvalid ? unknown.message : '', 'color: red')
  })

  it('fails when a built-in has no page, a page has no built-in, a key setting or a file is unknown', () => {
    if (goals instanceof CatalogInvalid) return assert.fail(goals.message)
    const stray = entry('ghost', '---\nreadme: x\n---\n\n## Use cases\n')
    if (stray instanceof CatalogInvalid) return assert.fail(stray.message)
    const problems = Catalog.validate({ catalog, entries: [goals, stray], exists: file => file !== 'b.png' })
    assert.deepStrictEqual(problems, [
      'built-in backlog has no catalog page: write docs/catalog/backlog.md (readme, use cases, key settings)',
      'docs/catalog/goals.md names b.png, which does not exist',
      'docs/catalog/ghost.md describes no built-in: rename it to a built-in id or delete it',
    ])
    const backlog = entry('backlog', '---\nreadme: r\n---\n\nBoard.\n\n## Key settings\n\n1. `backlog.nope`: x\n')
    if (backlog instanceof CatalogInvalid) return assert.fail(backlog.message)
    assert.deepStrictEqual(Catalog.validate({ catalog, entries: [goals, backlog], exists: () => true }), [
      'docs/catalog/backlog.md: key setting backlog.nope is not a backlog setting (mao config schema --plugin backlog)',
      'docs/catalog/backlog.md has no "## Use cases" section',
    ])
  })

  it('renders a page: default switch, recordings as terminal blocks, operations and settings tables', () => {
    if (goals instanceof CatalogInvalid) return assert.fail(goals.message)
    const backlog = catalog.plugins[0]
    if (backlog === undefined) return assert.fail('fixture')
    const page = Catalog.page({
      plugin: backlog,
      entry: { ...goals, id: 'backlog' },
      recordings: [['apps/cli/artifacts/x.txt', '$ mao backlog list\n```\nok\n']],
    })
    assert.include(page, 'off by default · turn on: `mao config set backlog.enabled true`')
    assert.include(page, '````ansi frame="terminal" title="x.txt"\n$ mao backlog list\n```\nok\n````', 'the fence outgrows backticks in the recording')
    assert.include(page, '| `backlog.list` | query | `mao backlog list` | Items \\| all. |')
    assert.include(page, '| `backlog.reviewMode` |  | installation, project | live | Review. |')
    assert.include(page, '<img src="../../a.png"')
  })
})

describe('profile builder', () => {
  const state: BuilderState = {
    switches: new Map([
      ['backlog', true],
      ['goals', false],
    ]),
    values: new Map<string, JsonValue>([
      ['backlog.reviewMode', 'human'],
      ['goals.defaultMaxRounds', 40],
    ]),
  }

  it('lists only real changes: a value on a plugin that ends up off, an invalid or default value is not one', () => {
    assert.deepStrictEqual(changes(catalog, state), [
      { _tag: 'Switch', plugin: 'backlog', enabled: true },
      { _tag: 'Setting', plugin: 'backlog', key: 'backlog.reviewMode', from: null, to: 'human' },
      { _tag: 'Switch', plugin: 'goals', enabled: false },
    ])
    assert.deepStrictEqual(changes(catalog, { switches: new Map(), values: new Map([['goals.defaultMaxRounds', 999]]) }), [])
    assert.deepStrictEqual(changes(catalog, emptyState), [])
  })

  it('writes the config export document mao config import reads, and the set commands', () => {
    const document = exportDocument({ catalog, state, exportedAt: '2026-11-25T00:00:00.000Z' })
    assert.deepStrictEqual(document.settings, [
      { key: 'backlog.enabled', scope: 'installation', value: true },
      { key: 'backlog.reviewMode', scope: 'installation', value: 'human' },
      { key: 'goals.enabled', scope: 'installation', value: false },
    ])
    assert.deepStrictEqual(document.plugins.builtin, [
      { id: 'backlog', enabled: true, enabledByDefault: false },
      { id: 'goals', enabled: false, enabledByDefault: true },
    ])
    assert.deepStrictEqual(setCommands(catalog, state), [
      'mao config set backlog.enabled true',
      `mao config set backlog.reviewMode '"human"'`,
      'mao config set goals.enabled false',
    ])
  })

  it.effect('writes a profile file that decodes with the runtime UserProfileFile schema', () =>
    Effect.gen(function* () {
      const file = profileFile({ catalog, state, name: 'alex', description: 'Mine.' })
      const decoded = yield* Schema.decodeUnknownEffect(UserProfileFile)(file, { onExcessProperty: 'error' })
      assert.deepStrictEqual(decoded.config, {
        plugins: { builtin: { backlog: { enabled: true, config: { reviewMode: 'human' } }, goals: { enabled: false } } },
      })
    }),
  )

  it.effect('share strings are mao1./maoprofile1. + base64url(gzip(json)) of the document', () =>
    Effect.gen(function* () {
      const document = exportDocument({ catalog, state, exportedAt: 'x' })
      const share = yield* Effect.promise(() => shareString('mao1.', document))
      assert.match(share, /^mao1\.[A-Za-z0-9_-]+$/u)
      const bytes = Uint8Array.from(atob(share.slice('mao1.'.length).replace(/-/gu, '+').replace(/_/gu, '/')), character => character.charCodeAt(0))
      const text = yield* Effect.promise(() => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text())
      assert.deepStrictEqual(JSON.parse(text), document)
      assert.match(yield* Effect.promise(() => shareString('maoprofile1.', {})), /^maoprofile1\./u)
    }),
  )

  it('round-trips the state through the URL fragment and drops what the catalog does not know', () => {
    const hash = stateToHash(state)
    assert.strictEqual(hash, 'on=backlog&off=goals&set.backlog.reviewMode=%22human%22&set.goals.defaultMaxRounds=40')
    assert.deepStrictEqual(stateFromHash(catalog, `#${hash}`), state)
    assert.deepStrictEqual(stateFromHash(catalog, '#on=ghost,goals&set.goals.defaultMaxRounds=0&set.nope=1'), emptyState)
  })

  it('starts from a built-in profile or from what an installation already sets', () => {
    const full = catalog.presets[0]
    if (full === undefined) return assert.fail('fixture')
    assert.deepStrictEqual(presetState(catalog, full), { switches: new Map([['backlog', true]]), values: new Map() })
    assert.deepStrictEqual(
      stateFromSettings(catalog, [
        { key: 'backlog.enabled', value: true },
        { key: 'goals.defaultMaxRounds', value: 12 },
        { key: 'goals.token', value: 'secret:X' },
        { key: 'server.port', value: 1 },
      ]),
      { switches: new Map([['backlog', true]]), values: new Map([['goals.defaultMaxRounds', 12]]) },
    )
  })
})
