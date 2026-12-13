import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * The repository is public: nothing shipped may name the maintainer's accounts, machines or home directory. This
 * guard reads what a build ships and what a person copies — each workspace's `src` and `ui`, and the skills under
 * `.agents/skills` — and refuses the identifiers that only ever meant one person's setup. Test fixtures, artifacts,
 * plans and research notes are out of its reach on purpose: they are evidence of a run, not a default anyone inherits.
 *
 * Add an identifier here only when it is a personal account or machine. The project's own repository identity
 * (`astahmer/notrecode`, `github.com/astahmer/...`) is not one: it is where this repository lives.
 */

/** The owner's accounts, machines and home path: a personal setup, never a shipped default. */
const ownerNames: ReadonlyArray<{ readonly what: string; readonly pattern: RegExp }> = [
  { what: 'a Codex account of the maintainer', pattern: /\bcodex-(alex2|emialex)\b/u },
  { what: 'an OpenCode Go account of the maintainer', pattern: /\bopencode-go[-_](alex|mathias)\b/u },
  { what: 'the maintainer’s Linux CI host', pattern: /cachyos/iu },
  { what: 'the maintainer’s Mac', pattern: /m1-perso/iu },
  { what: 'the maintainer’s WSL box', pattern: /emi-wsl/iu },
  { what: 'the maintainer’s second box', pattern: /\bEmi\b/u },
  { what: 'the maintainer’s home directory', pattern: /\/Users\/astahmer\b/u },
  { what: 'the maintainer’s own checkout path', pattern: /\/Users\/alex\b/u },
  { what: 'the maintainer’s Linux checkout path', pattern: /\/home\/emi\b/u },
  { what: 'the maintainer’s ssh login', pattern: /\bastahmer@\w/u },
]

const scannedExtensions = /\.(?:ts|tsx|js|jsx|json|sh|md)$/u

/** A directory a guard never reads: installed code, build output, tests, recorded evidence. */
const skipped = (relative: string) => /(^|\/)(node_modules|dist|\.jj|test|tests|artifacts|fixtures|bench|plans|verification|docs)\//u.test(relative)

const walk = (root: string, relative: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(root, relative)
    if (skipped(`${relative}/`)) return []
    const files: Array<string> = []
    for (const entry of yield* fs.readDirectory(directory, { recursive: true })) {
      const file = `${relative}/${entry}`
      if (!scannedExtensions.test(entry)) continue
      if (skipped(file)) continue
      files.push(file)
    }

    return files
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))

describe('product source and skills name no one person', () => {
  it.effect(
    'refuses the maintainer’s accounts, machines and home path',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(import.meta.dirname, '..', '..', '..')
        // Each workspace's `src`, and the skills: the two places a build or a person reads as shipped material.
        const workspaces = ['apps', 'packages', 'plugins']
        const files: Array<string> = []
        for (const group of workspaces) {
          for (const name of yield* fs.readDirectory(path.join(root, group)).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
            // `src` is what a build runs; `ui` is the browser half a web plugin ships.
            for (const part of ['src', 'ui'])
              if (yield* fs.exists(path.join(root, group, name, part))) files.push(...(yield* walk(root, `${group}/${name}/${part}`)))
          }
        }
        files.push(...(yield* walk(root, '.agents/skills')))

        const found: Array<string> = []
        for (const file of files) {
          const text = yield* fs.readFileString(path.join(root, file)).pipe(Effect.orElseSucceed(() => ''))
          if (text === '') continue
          text.split('\n').forEach((line, index) => {
            for (const owner of ownerNames) if (owner.pattern.test(line)) found.push(`${file}:${index + 1} names ${owner.what}: ${line.trim()}`)
          })
        }
        assert.deepStrictEqual(
          found,
          [],
          'a shipped source file or skill names the maintainer’s own setup; use a neutral placeholder (a generic account or machine name) instead',
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    // Reads every shipped source file and skill: 0.7 s idle, past 10 s on a lander at load 2.5 per core (2026-12-13).
    60_000,
  )
})
