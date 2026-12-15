import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * The product was renamed to NOTREcode before its first release, with no alias for the old names (AGENTS.md
 * pre-release rule). This guard reads every text file of the tree and refuses the old product and bot names, and the old
 * command name as a word, outside `old-product-name-allowlist.json`, which names each file allowed to keep them and why:
 *
 * 1. `externalNames`: a name that lives outside the repository and only changes there (the release runner's label, a
 *    fleet host's checkout path, the Discord bot) — rename it outside first, then here.
 * 2. `aboutTheRename`: text about the rename itself (release notes, the rename plan and decision rows).
 * 3. `recordings`: CLI transcripts and captures recorded before the rename; a retake drops its entry.
 *
 * An allowed file that no longer holds the name fails too, so the list only shrinks.
 */

// Spelled in parts so this file is not a hit of its own.
const oldProduct = new RegExp(['ma' + 'ocode', 'ma' + 'obot'].join('|'), 'iu')
// The command is lower case only: an upper-case shell variable of that name in a recorded script is not the command.
const oldCommand = new RegExp(String.raw`\b${'ma' + 'o'}\b`, 'u')
const holdsOldName = (text: string) => oldProduct.test(text) || oldCommand.test(text)

const Allowlist = Schema.Struct({
  externalNames: Schema.Array(Schema.String),
  aboutTheRename: Schema.Array(Schema.String),
  recordings: Schema.Array(Schema.String),
})

const scanned = /\.(?:ts|tsx|mts|js|jsx|mjs|cjs|json|jsonc|ndjson|md|mdx|txt|ya?ml|sh|toml|nix|html|css|svg|service|plist)$/u

/**
 * The tree is what the VCS tracks: ignored build output (the docs site's generated pages, `dist`, `node_modules`) is
 * rebuilt from it and would only repeat the hits of its sources. A jj workspace has no `.git`, a lander's git checkout
 * has no `.jj`, so the command follows the checkout. A `test:remote` snapshot has neither: it carries the `jj file list`
 * its coordinator took, as `.notrecode/test-remote-files` (`tooling/test-remote/main.ts`), and that is the list read.
 */
const trackedFiles = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const shipped = path.join(root, '.notrecode/test-remote-files')
    if (!(yield* fs.exists(path.join(root, '.jj'))) && !(yield* fs.exists(path.join(root, '.git'))) && (yield* fs.exists(shipped)))
      return (yield* fs.readFileString(shipped)).split('\0').filter(file => file !== '' && scanned.test(file))
    const [command, args] = (yield* fs.exists(path.join(root, '.jj')))
      ? (['jj', ['--no-pager', '--color=never', 'file', 'list']] as const)
      : (['git', ['ls-files', '--cached', '--others', '--exclude-standard']] as const)
    const listed = yield* captureProcess({ command, args, cwd: root, timeout: '60 seconds', maxBytes: 32 * 1024 * 1024 })
    assert.strictEqual(listed.exitCode, 0, `\`${command} ${args.join(' ')}\` could not list the tree: ${listed.stderr}`)

    return listed.stdout.split('\n').filter(file => file !== '' && scanned.test(file))
  })

describe('the tree names the product NOTREcode', () => {
  it.effect(
    'refuses the old product name outside the allowlist, and an allowlisted file that no longer holds it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(import.meta.dirname, '..', '..', '..')
        const allowlist = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Allowlist))(
          yield* fs.readFileString(path.join(import.meta.dirname, 'old-product-name-allowlist.json')),
        )
        const allowed = new Set([...allowlist.externalNames, ...allowlist.aboutTheRename, ...allowlist.recordings])

        const unexpected: Array<string> = []
        const holding = new Set<string>()
        for (const file of yield* trackedFiles(root)) {
          const text = yield* fs.readFileString(path.join(root, file)).pipe(Effect.orElseSucceed(() => ''))
          if (!holdsOldName(text)) continue
          holding.add(file)
          if (allowed.has(file)) continue
          text.split('\n').forEach((line, index) => {
            if (holdsOldName(line)) unexpected.push(`${file}:${index + 1}: ${line.trim().slice(0, 160)}`)
          })
        }
        assert.deepStrictEqual(unexpected, [], 'the product is NOTREcode: use notrecode, notre or NOTRECODE_ (an external name goes in the allowlist with why)')
        assert.deepStrictEqual(
          [...allowed].filter(file => !holding.has(file)),
          [],
          'these allowlisted files no longer hold the old name: remove them from old-product-name-allowlist.json',
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    // Reads every text file of the tree once.
    60_000,
  )
})
