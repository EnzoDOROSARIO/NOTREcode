import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { expect } from 'vitest'
import { attribute, CpuProfile, ownerOf } from '../attribute.ts'

/**
 * One hand-written `.cpuprofile` with seven nodes and seven samples, so every number the attribution reports is
 * arithmetic a reader can check by hand: sample `i` is charged `timeDeltas[i + 1]`, the last sample nothing.
 *
 * Real numbers from a real run would make this file a wall-clock test and its numbers would move with the machine.
 */

const tiny = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs.readFileString(path.join(import.meta.dirname, 'fixtures/tiny.cpuprofile'))
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(CpuProfile))(text)
})

describe('cpu profile attribution', () => {
  it.effect('charges sample i the delta before it, and the last sample nothing', () =>
    Effect.gen(function* () {
      const profile = yield* tiny
      const result = attribute({ profile, root: '/R', top: 15 })
      // 1.0 + 1.0 + 0 ms for `invoke` (samples 0, 1 and 6), 2.0 for `run`, then the pseudo frames.
      expect(result.owners.map(owner => [owner.owner, owner.selfMillis])).toStrictEqual([
        ['@effect/sql', 2],
        ['packages/kernel', 2],
        ['(idle)', 0.5],
        ['node', 0.5],
        ['(garbage collector)', 0.3],
      ])
      expect(result.totalMillis).toBe(5.3)
      expect(result.idleMillis).toBe(0.5)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reports a share of busy time, so idle never dilutes a cost', () =>
    Effect.gen(function* () {
      const result = attribute({ profile: yield* tiny, root: '/R', top: 15 })
      // busy = the reported 5.3 - 0.5 ms, and a tie on self time is ordered by owner name.
      expect(result.owners.map(owner => owner.share)).toStrictEqual([0.417, 0.417, 0.104, 0.104, 0.063])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names the source line and function of the top frame, relative to the root', () =>
    Effect.gen(function* () {
      const result = attribute({ profile: yield* tiny, root: '/R', top: 2 })
      // A tie on self time is ordered by the frame text, which starts with its root-relative path.
      expect(result.frames).toStrictEqual([
        { frame: 'node_modules/.pnpm/x/node_modules/@effect/sql/dist/a.js:1 run', owner: '@effect/sql', selfMillis: 2 },
        { frame: 'packages/kernel/src/kernel.ts:10 invoke', owner: 'packages/kernel', selfMillis: 2 },
      ])
      const wider = attribute({ profile: yield* tiny, root: '/R', top: 15 })
      expect(wider.frames.map(frame => frame.frame)).toContain('packages/kernel/src/kernel.ts:10 invoke')
      expect(wider.frames.map(frame => frame.frame)).toContain('(native):0 (garbage collector)')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('owns a frame by its package, dependency, Node internal or nothing at all', () => {
    expect(ownerOf('file:///R/tooling/land/main.ts', '/R')).toBe('tooling/land')
    expect(ownerOf('file:///R/node_modules/effect/dist/x.js', '/R')).toBe('effect')
    // The last `node_modules/` wins: a pnpm store path is the package it stores, not `.pnpm`.
    expect(ownerOf('file:///R/node_modules/.pnpm/x/node_modules/@effect/sql/dist/a.js', '/R')).toBe('@effect/sql')
    expect(ownerOf('node:fs', '/R', 'readFileSync')).toBe('node')
    expect(ownerOf('node:internal/modules/cjs/loader', '/R', '(idle)')).toBe('(idle)')
    expect(ownerOf('', '/R', '(garbage collector)')).toBe('(garbage collector)')
    // Outside the root, and not a Node internal: no bucket claims it.
    expect(ownerOf('file:///tmp/elsewhere/x.js', '/R')).toBe('other')
    expect(ownerOf('webpack:///./src/index.js', '/R')).toBe('other')
  })

  it.effect('refuses a file that is not a CPU profile', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(Schema.decodeUnknownEffect(Schema.fromJsonString(CpuProfile))('{"nodes": []}'))
      expect(exit._tag).toBe('Failure')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
