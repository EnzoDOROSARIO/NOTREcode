import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { DiskRoot } from '../src/contracts.ts'
import { makeWalkChild } from '../src/walk-child.ts'
import { walkLines, walkOfLines } from '../src/walk-lines.ts'
import { type DiskWalk, walkRoots } from '../src/walk.ts'

const root = (id: string, at: string): DiskRoot => ({ id, path: at, label: id, kind: 'thread', source: 'config' })

/** What both walks must agree on: everything but the time it took, whatever order the file system lists names in. */
const facts = (walk: DiskWalk) => ({
  ...walk,
  elapsedMs: 0,
  links: [...walk.links].sort((left, right) => left.key.localeCompare(right.key)),
})

describe('the disk walk in a process of its own', () => {
  it.effect('answers what the walk in this process does: shared files, roles, times and a folder that is gone', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const base = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-disk-child-' })
      const [one, two] = [path.join(base, 'one'), path.join(base, 'two')]
      yield* fs.makeDirectory(path.join(one, 'node_modules', 'pkg'), { recursive: true })
      yield* fs.makeDirectory(path.join(one, 'dist'), { recursive: true })
      yield* fs.makeDirectory(two, { recursive: true })
      yield* fs.writeFileString(path.join(one, 'main é.ts'), 'x'.repeat(5_000))
      yield* fs.writeFileString(path.join(one, 'dist', 'app.js'), 'x'.repeat(9_000))
      yield* fs.writeFileString(path.join(one, 'node_modules', 'pkg', 'index.js'), 'x'.repeat(20_000))
      yield* fs.link(path.join(one, 'node_modules', 'pkg', 'index.js'), path.join(two, 'linked.js'))
      yield* fs.link(path.join(one, 'main é.ts'), path.join(base, 'outside.ts'))
      const request = {
        roots: [root('one', one), root('two', two), { ...root('gone', path.join(base, 'gone')), kind: 'store' as const }],
        maxFiles: 100,
        deferDependencies: false,
      }

      const child = yield* makeWalkChild()
      assert.isDefined(child, 'a checkout has the child beside it')
      const apart = yield* child(request)
      const here = yield* walkRoots(request)

      assert.deepStrictEqual(facts(apart), facts(here))
      assert.strictEqual(apart.files, 4)
      assert.strictEqual(apart.links.length, 2)
      assert.strictEqual(apart.errors.length, 1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('an answer that stops before its last line is no answer', () => {
    const walk: DiskWalk = {
      roots: [],
      links: Array.from({ length: 1_201 }, (_, index) => ({ key: `1:${String(index)}`, bytes: 1, links: 2, holders: ['one'] })),
      files: 1_201,
      dirs: 1,
      elapsedMs: 1,
      errors: [],
      truncated: false,
    }
    const lines = [...walkLines(walk)]
    assert.deepStrictEqual(walkOfLines(lines), walk)
    assert.isUndefined(walkOfLines(lines.slice(0, -1)))
  })
})
