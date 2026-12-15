import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Audit } from '../../audit/rules.ts'
import { AllowedHints, HandEdits, type SourceText } from '../hints.ts'

/** The scanned surface: the plugin, package and CLI sources a person or an agent reads, never their tests. */
const sourceRoots = (root: string): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const under = (area: 'packages' | 'plugins') =>
      Effect.flatMap(fs.readDirectory(path.join(root, area)), entries =>
        Effect.filter(
          entries.map(entry => path.join(root, area, entry, 'src')),
          source => fs.exists(source),
        ),
      )
    const [packages, plugins] = yield* Effect.all([under('packages'), under('plugins')], { concurrency: 2 })

    return [path.join(root, 'apps/cli/src'), ...packages, ...plugins]
  })

const repositoryRoot = Effect.map(Effect.service(Path.Path), path => path.resolve(import.meta.dirname, '../../..'))

const listSources = (root: string): Effect.Effect<ReadonlyArray<SourceText>> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const walk = (directory: string): Effect.Effect<ReadonlyArray<string>> =>
      Effect.flatMap(fs.readDirectory(directory), entries =>
        Effect.forEach(
          entries.filter(entry => !entry.startsWith('.') && entry !== 'node_modules'),
          entry => {
            const full = path.join(directory, entry)
            return Effect.flatMap(fs.stat(full), info => (info.type === 'Directory' ? walk(full) : Effect.succeed([full])))
          },
          { concurrency: 8 },
        ).pipe(Effect.map(lists => lists.flat())),
      )
    const roots = yield* sourceRoots(root)
    const files = yield* Effect.forEach(roots, walk, { concurrency: 4 }).pipe(Effect.map(lists => lists.flat()))
    return yield* Effect.forEach(
      files.filter(file => file.endsWith('.ts')),
      file => Effect.map(fs.readFileString(file), (text): SourceText => ({ path: path.relative(root, file), text })),
      { concurrency: 16 },
    )
  })

const readAllowlist = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const text = yield* fs.readFileString(path.join(root, 'tooling/obvious/allow.json'))
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(AllowedHints))(text)
  })

describe('the hand-edit scan', () => {
  it('flags a config.json instruction and a JSON object example, and leaves a command alone', () => {
    const flagged = HandEdits.of({
      path: 'apps/cli/src/x.ts',
      text: [
        'const a = \'Set "federation": { "enabled": true } in ~/.notrecode/config.json, then start a server.\'',
        'const b = \'Add { "token": "secret:ALIAS", "participant": { "id": "me" } } under server.tokens.\'',
        "const c = 'Run `notre config set server.port 8080`, or pass --port.'",
      ].join('\n'),
    })
    assert.deepStrictEqual(
      flagged.map(violation => ({ line: violation.line, rule: violation.rule })),
      [
        { line: 1, rule: 'config-file-edit' },
        { line: 2, rule: 'json-edit' },
      ],
    )
  })

  it('skips comments: a doc comment that names config.json never reaches a person', () => {
    assert.deepStrictEqual(HandEdits.of({ path: 'packages/x/src/y.ts', text: '/** `participant` in config.json. */\nconst a = 1\n' }), [])
  })

  it('keeps a reviewed literal, and reports the entry once the literal is edited away', () => {
    const path = 'plugins/x/src/y.ts'
    const allow = [{ path, match: '"hooks": {', reason: 'the file format it rejected' }]
    const reviewed = HandEdits.review([{ path, text: 'export const why = \'an object with "hooks": { … }\'\n' }], allow)
    assert.deepStrictEqual(reviewed.violations, [])
    assert.deepStrictEqual(reviewed.stale, [])
    const fixed = HandEdits.review([{ path, text: 'export const why = "the hooks file is malformed"\n' }], allow)
    assert.deepStrictEqual(fixed.violations, [])
    assert.deepStrictEqual(fixed.stale, allow)
  })
})

describe('the obvious rule on the sources', () => {
  // reason: reads and parses every plugin, package and CLI source (about 1 500 files), which a loaded machine slows further
  it.effect(
    'no hint sends a person to edit config.json or to paste a JSON object',
    () =>
      Effect.gen(function* () {
        const root = yield* repositoryRoot
        const sources = yield* listSources(root)
        const allow = yield* readAllowlist(root)
        const report = HandEdits.review(sources, allow)
        const listed = report.violations.map(violation => `${violation.path}:${violation.line} [${violation.rule}] ${violation.text}`)
        assert.deepStrictEqual(listed, [])
        const stale = report.stale.map(entry => `${entry.path} ${entry.match}`)
        assert.deepStrictEqual(stale, [])
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  // reason: the same walk, then the audit's parse of every file that declares a tagged error
  it.effect(
    'every tagged error carries a hint, or says why it cannot',
    () =>
      Effect.gen(function* () {
        const root = yield* repositoryRoot
        const sources = yield* listSources(root)
        const listed = sources
          .filter(source => source.text.includes('TaggedError'))
          .flatMap(source => Audit.analyzeFile({ path: source.path, text: source.text }).findings)
          .filter(finding => finding.rule === 'error-hint' && finding.severity === 'warn')
          .map(finding => `${finding.path}:${finding.line} ${finding.message}`)
        assert.deepStrictEqual(listed, [])
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})
