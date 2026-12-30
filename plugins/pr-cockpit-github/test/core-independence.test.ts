import '@notrecode/pr-cockpit/testing/no-network'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path, PlatformError } from 'effect'

const filesUnder = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files: Array<string> = []
    const visit = (current: string): Effect.Effect<void, PlatformError.PlatformError> =>
      Effect.gen(function* () {
        const entries = yield* fs.readDirectory(current)
        for (const entry of entries) {
          if (entry === 'node_modules') continue
          const full = path.join(current, entry)
          const info = yield* fs.stat(full)
          if (info.type === 'Directory') {
            yield* visit(full)
          } else if (info.type === 'File') {
            files.push(full)
          }
        }
      })
    yield* visit(directory)
    return files
  })

describe('the GitHub plugin is separate from PR Cockpit', () => {
  it.effect('no source, UI, test or manifest file of plugins/pr-cockpit names, imports or points at pr-cockpit-github', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve()
      const coreDirectory = path.join(root, 'plugins', 'pr-cockpit')
      // The README, features.json and third-party notices may point readers to the GitHub plugin; only the code, UI, tests and manifest must stay free of it.
      const sourceFiles = yield* filesUnder(path.join(coreDirectory, 'src'))
      const uiFiles = yield* filesUnder(path.join(coreDirectory, 'ui'))
      const testFiles = yield* filesUnder(path.join(coreDirectory, 'test'))
      const manifest = path.join(coreDirectory, 'package.json')
      const files = [...sourceFiles, ...uiFiles, ...testFiles, manifest]

      expect(sourceFiles.length).toBeGreaterThan(0)
      expect(uiFiles.length).toBeGreaterThan(0)
      expect(testFiles.length).toBeGreaterThan(0)
      expect(yield* fs.exists(manifest)).toBe(true)

      const named = files.filter(file => /pr-cockpit-github/u.test(path.basename(file)))
      const mentions: Array<string> = []
      for (const file of files) {
        const text = yield* fs.readFileString(file)
        if (/pr-cockpit-github|@notrecode\/pr-cockpit-github|plugins\/pr-cockpit-github/u.test(text)) {
          mentions.push(path.relative(root, file))
        }
      }
      expect(named).toEqual([])
      expect(mentions).toEqual([])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
