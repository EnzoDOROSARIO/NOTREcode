import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { Feature } from '../src/features/schema.ts'
import { copyProofs, proofWrites, resolveFeature } from '../src/scratch/main.ts'
import { parse } from '../src/scratch/usage.ts'

/**
 * `shot --feature <plugin>/<id>`: the feature's `reach` decides where the scratch browser goes and which text it waits
 * for, and its `screenshot` proof says where `--update` puts the pair. Both are resolved from a real features.json
 * found through the catalog page, so a fixture repository is the narrowest proof.
 */

it.effect('preserves repeated interaction flags in the order they were given', () =>
  Effect.gen(function* () {
    const parsed = yield* parse(['shot', '--click', 'thread', '--select', '#open-settings', '--role', 'tab:Usage', '--click', 'check'])
    expect(parsed.steps).toEqual([
      { kind: 'text', text: 'thread' },
      { kind: 'select', selector: '#open-settings' },
      { kind: 'role', role: 'tab', name: 'Usage' },
      { kind: 'text', text: 'check' },
    ])
  }),
)

it.effect('--press joins the same ordered list, so a capture can move the keyboard after a search', () =>
  Effect.gen(function* () {
    const parsed = yield* parse(['shot', '--type', '#picker-search=personal', '--press', 'ArrowDown'])
    expect(parsed.steps).toEqual([
      { kind: 'type', selector: '#picker-search', text: 'personal' },
      { kind: 'press', key: 'ArrowDown' },
    ])
  }),
)

it.effect('--storage writes a localStorage entry in the ordered list, the value whole after the first =', () =>
  Effect.gen(function* () {
    const parsed = yield* parse(['shot', '--storage', 'notrecode.context-column={"open":true,"width":560}', '--press', 'Home'])
    expect(parsed.steps).toEqual([
      { kind: 'storage', key: 'notrecode.context-column', value: '{"open":true,"width":560}' },
      { kind: 'press', key: 'Home' },
    ])
  }),
)

it.effect('--storage with no key is refused with the flag named', () =>
  Effect.gen(function* () {
    const refused = yield* Effect.flip(parse(['shot', '--storage', '=560']))
    expect(refused.message).toBe('--storage =560 is not <key>=<value>')
  }),
)

it.effect('--type fills the one element its selector names, in the order it was given, and keeps the text after the first =', () =>
  Effect.gen(function* () {
    const parsed = yield* parse(['shot', '--type', '#thread-search=typescript', '--click', 'Menu', '--type', "#thread-search='a=b'"])
    expect(parsed.steps).toEqual([
      { kind: 'type', selector: '#thread-search', text: 'typescript' },
      { kind: 'text', text: 'Menu' },
      { kind: 'type', selector: '#thread-search', text: 'a=b' },
    ])
    // An empty text is a real step: it clears a field that starts filtered.
    const cleared = yield* parse(['shot', '--type', '#thread-search='])
    expect(cleared.steps).toEqual([{ kind: 'type', selector: '#thread-search', text: '' }])
  }),
)

it.effect('--type refuses a value without a selector or an =, naming the shape to pass', () =>
  Effect.gen(function* () {
    for (const value of ['typescript', '=typescript', '  =typescript']) {
      const refused = yield* Effect.result(parse(['shot', '--name', 'x', '--type', value]))
      expect(refused._tag, value).toBe('Failure')
      if (refused._tag === 'Failure') {
        expect(refused.failure._tag).toBe('UsageError')
        expect(refused.failure.message).toContain(`--type ${value} is not <selector>=<text>`)
        expect(refused.failure.hint).toContain("--type '#thread-search=typescript'")
      }
    }
    const missing = yield* Effect.result(parse(['shot', '--name', 'x', '--type']))
    expect(missing._tag).toBe('Failure')
    if (missing._tag === 'Failure') expect(missing.failure.message).toBe('--type needs a value')
  }),
)

it.effect('--role refuses a value that is not <role>:<name>, naming the shape to pass', () =>
  Effect.gen(function* () {
    for (const value of ['Usage', ':Usage', 'tab:', ' :Usage']) {
      const refused = yield* Effect.result(parse(['shot', '--name', 'x', '--role', value]))
      expect(refused._tag, value).toBe('Failure')
      if (refused._tag === 'Failure') {
        expect(refused.failure._tag).toBe('UsageError')
        expect(refused.failure.message).toContain(`--role ${value} is not <role>:<name>`)
        expect(refused.failure.hint).toContain("--role 'tab:Usage'")
      }
    }
    // The name may itself hold a colon; the first one splits role from name.
    const parsed = yield* parse(['shot', '--name', 'x', '--role', 'button:Open: settings'])
    expect(parsed.steps).toEqual([{ kind: 'role', role: 'button', name: 'Open: settings' }])
  }),
)

it.effect('--select refuses an empty selector, and a missing value, before any browser starts', () =>
  Effect.gen(function* () {
    const empty = yield* Effect.result(parse(['shot', '--name', 'x', '--select', '']))
    expect(empty._tag).toBe('Failure')
    if (empty._tag === 'Failure') {
      expect(empty.failure._tag).toBe('UsageError')
      expect(empty.failure.message).toBe('--select needs a CSS selector')
    }
    const missing = yield* Effect.result(parse(['shot', '--name', 'x', '--select']))
    expect(missing._tag).toBe('Failure')
    if (missing._tag === 'Failure') expect(missing.failure.message).toBe('--select needs a value')
  }),
)

const board: Feature = {
  id: 'board',
  title: 'The board',
  summary: 'People and agents share one kanban board.',
  surfaces: ['web'],
  operations: [],
  reach: { at: '/', expect: 'Board' },
  proof: [{ kind: 'screenshot', desktop: 'apps/web/artifacts/backlog-desktop-01-board.png', phone: 'apps/web/artifacts/backlog-phone-01-board.png' }],
}

const review: Feature = {
  id: 'review-gate',
  title: 'The review gate',
  summary: 'An item in review asks a person before it goes to done.',
  surfaces: ['web'],
  operations: [],
  reach: { at: '/', expect: 'In review', phoneTap: 'Threads' },
  proof: [{ kind: 'screenshot', desktop: 'apps/web/artifacts/backlog-desktop-04-confirm.png' }],
}

const noReach: Feature = { id: 'tracker-sync', title: board.title, summary: board.summary, surfaces: board.surfaces, operations: [], proof: [] }
const noScreenshot: Feature = { ...board, id: 'agent-pickup', surfaces: ['agent'], proof: [] }

/** A repository laid out like the real one: a catalog page whose `readme:` leads to the plugin's features.json. */
const repository = (features: ReadonlyArray<Feature>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'scratch-shot-' })
    const files = {
      'docs/catalog/backlog.md': '---\nreadme: plugins/backlog/README.md\n---\n\nA board.\n',
      'plugins/backlog/README.md': '# backlog\n',
      'plugins/backlog/features.json': JSON.stringify({ plugin: 'backlog', features }, null, 2),
    } satisfies Record<string, string>
    for (const [file, content] of Object.entries(files)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
      yield* fs.writeFileString(path.join(root, file), content)
    }

    return root
  })

describe('shot --feature', () => {
  it.effect("maps a feature's reach onto the shot options, named <plugin>-<id>", () =>
    Effect.gen(function* () {
      const root = yield* repository([board, review, noReach])
      const target = yield* resolveFeature({ repoRoot: root, plugin: 'backlog', feature: 'board' })
      expect(target.name).toBe('backlog-board')
      expect([target.at, target.expect, target.phoneTap]).toEqual(['/', 'Board', undefined])
      expect(target.file).toBe('plugins/backlog/features.json')
      expect(target.screenshots).toEqual([
        {
          desktop: 'apps/web/artifacts/backlog-desktop-01-board.png',
          phone: 'apps/web/artifacts/backlog-phone-01-board.png',
        },
      ])

      const phone = yield* resolveFeature({ repoRoot: root, plugin: 'backlog', feature: 'review-gate' })
      expect(phone.name).toBe('backlog-review-gate')
      expect(phone.phoneTap).toBe('Threads')
      expect(phone.screenshots).toEqual([{ desktop: 'apps/web/artifacts/backlog-desktop-04-confirm.png', phone: undefined }])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a feature with no reach, and an id the file does not list, are usage errors that say what to edit', () =>
    Effect.gen(function* () {
      const root = yield* repository([board, review, noReach])
      const unreachable = yield* Effect.result(resolveFeature({ repoRoot: root, plugin: 'backlog', feature: 'tracker-sync' }))
      expect(unreachable._tag).toBe('Failure')
      if (unreachable._tag === 'Failure') {
        expect(unreachable.failure._tag).toBe('UsageError')
        expect(unreachable.failure.message).toContain('backlog/tracker-sync has no reach')
        expect('hint' in unreachable.failure ? unreachable.failure.hint : '').toContain('"reach"')
      }

      const unknown = yield* Effect.result(resolveFeature({ repoRoot: root, plugin: 'backlog', feature: 'nope' }))
      expect(unknown._tag).toBe('Failure')
      if (unknown._tag === 'Failure') {
        expect(unknown.failure._tag).toBe('UsageError')
        expect(unknown.failure.message).toContain('no feature backlog/nope')
        expect('hint' in unknown.failure ? unknown.failure.hint : '').toContain('board')
      }

      const plugin = yield* Effect.result(resolveFeature({ repoRoot: root, plugin: 'nothere', feature: 'board' }))
      expect(plugin._tag).toBe('Failure')
      if (plugin._tag === 'Failure') expect(plugin.failure.message).toContain('no features.json declares plugin nothere')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('--feature without a slash is a usage error naming the shape to pass', () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(parse(['shot', '--feature', 'board']))
      expect(result._tag).toBe('Failure')
      if (result._tag === 'Failure') {
        expect(result.failure._tag).toBe('UsageError')
        expect(result.failure.hint).toContain('--feature <plugin>/<id>')
      }
      // The flags themselves parse: the shot command reads both of them.
      const parsed = yield* parse(['shot', '--feature', 'backlog/board', '--update'])
      expect(parsed.command).toBe('shot')
      expect(parsed.flags.get('--feature')).toBe('backlog/board')
      expect(parsed.switches.has('--update')).toBe(true)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('--update preserves the declared format of each feature proof', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const from = path.join(root, 'capture.webp')
      const bytes = Uint8Array.from(atob('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=='), c => c.charCodeAt(0))
      yield* fs.writeFile(from, bytes)
      yield* copyProofs({
        repoRoot: root,
        writes: [
          { from, to: 'legacy.png' },
          { from, to: 'current.webp' },
        ],
      })
      expect(Array.from(yield* fs.readFile(path.join(root, 'current.webp')))).toEqual(Array.from(bytes))
      expect(Array.from((yield* fs.readFile(path.join(root, 'legacy.png'))).slice(0, 4))).toEqual([137, 80, 78, 71])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('--update copies the pair onto the screenshot proof paths, and needs both halves and a pair', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* repository([board, review, noReach, noScreenshot])
      const evidence = path.join(root, 'evidence')
      yield* fs.makeDirectory(evidence)
      const desktop = path.join(evidence, 'backlog-board-desktop.png')
      const phone = path.join(evidence, 'backlog-board-phone.png')
      yield* fs.writeFileString(desktop, 'desktop png')
      yield* fs.writeFileString(phone, 'phone png')

      const target = yield* resolveFeature({ repoRoot: root, plugin: 'backlog', feature: 'board' })
      const writes = yield* proofWrites({
        target,
        captures: [
          { viewport: 'desktop', file: desktop },
          { viewport: 'phone', file: phone },
        ],
      })
      expect(writes).toEqual([
        { from: desktop, to: 'apps/web/artifacts/backlog-desktop-01-board.png' },
        { from: phone, to: 'apps/web/artifacts/backlog-phone-01-board.png' },
      ])
      const written = yield* copyProofs({ repoRoot: root, writes })
      expect(written).toEqual(['apps/web/artifacts/backlog-desktop-01-board.png', 'apps/web/artifacts/backlog-phone-01-board.png'])
      expect(yield* fs.readFileString(path.join(root, 'apps/web/artifacts/backlog-desktop-01-board.png'))).toBe('desktop png')
      expect(yield* fs.readFileString(path.join(root, 'apps/web/artifacts/backlog-phone-01-board.png'))).toBe('phone png')

      // A feature proof that names no screenshot has nowhere for --update to write.
      const bare = yield* resolveFeature({ repoRoot: root, plugin: 'backlog', feature: 'agent-pickup' })
      const refused = yield* Effect.result(proofWrites({ target: bare, captures: [{ viewport: 'desktop', file: desktop }] }))
      expect(refused._tag).toBe('Failure')
      if (refused._tag === 'Failure') {
        expect(refused.failure._tag).toBe('UsageError')
        expect(refused.failure.hint).toContain('screenshot')
      }

      // Half a pair captured is refused, not written onto one path.
      const half = yield* Effect.result(proofWrites({ target, captures: [{ viewport: 'desktop', file: desktop }] }))
      expect(half._tag).toBe('Failure')
      if (half._tag === 'Failure') expect(half.failure.message).toContain('phone was not captured')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
