import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { SqlClient } from 'effect/sql'
import { probeMigrations, makeProbeStore } from '../src/version-probe-store.ts'

/**
 * The probe cache is what makes a second `notre doctor` (a new process) answer without spawning every CLI: a row is stored
 * with the fingerprint it was read at and read back only while that fingerprint still matches. These tests prove the store
 * half on the real SQLite driver; the inventory compares the fingerprints.
 */

const stored = {
  executable: 'claude',
  fingerprints: [{ path: '/opt/bin/claude', text: 'File:1234:1700000000000' }],
  shadowedPaths: ['/usr/bin/claude'],
  location: { resolvedPath: '/opt/bin/claude', realPath: '/opt/claude-1.2.3/bin/claude' },
  state: { installedState: 'installed' as const, versionKind: 'semver' as const, version: '1.2.3', args: [], observedAt: 1_700_000_000_000 },
}

const migrate = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* Effect.forEach(probeMigrations, migration => migration.run)

  return sql
})

describe('the harness version probe cache', () => {
  it.effect('keeps what a probe found, with the fingerprint it was read at', () =>
    Effect.gen(function* () {
      const sql = yield* migrate
      const store = makeProbeStore(sql)
      assert.isTrue(Option.isNone(yield* store.get({ lookup: 'lookup-a', provider: 'claude' })), 'nothing is cached yet')
      yield* store.put({ lookup: 'lookup-a', provider: 'claude', probe: stored })
      const found = yield* store.get({ lookup: 'lookup-a', provider: 'claude' })
      assert.deepStrictEqual(Option.getOrThrow(found), stored)
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:' }))),
  )

  it.effect('keys a row by its lookup and provider, so two PATHs keep their own readings', () =>
    Effect.gen(function* () {
      const sql = yield* migrate
      const store = makeProbeStore(sql)
      yield* store.put({ lookup: 'lookup-a', provider: 'claude', probe: stored })
      yield* store.put({
        lookup: 'lookup-b',
        provider: 'claude',
        probe: { ...stored, executable: 'claude', state: { ...stored.state, version: '2.0.0' } },
      })
      assert.deepStrictEqual(Option.getOrThrow(yield* store.get({ lookup: 'lookup-a', provider: 'claude' })).state.version, '1.2.3')
      assert.deepStrictEqual(Option.getOrThrow(yield* store.get({ lookup: 'lookup-b', provider: 'claude' })).state.version, '2.0.0')
      assert.isTrue(Option.isNone(yield* store.get({ lookup: 'lookup-b', provider: 'codex' })))
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:' }))),
  )

  it.effect('a row this version cannot decode reads as no row, so the probe runs instead of answering wrong', () =>
    Effect.gen(function* () {
      const sql = yield* migrate
      const store = makeProbeStore(sql)
      yield* sql`INSERT INTO ai_harness_probes (lookup, provider, executable, fingerprints, shadowed_paths, location, state, read_at)
        VALUES (${'lookup-a'}, ${'claude'}, ${'claude'}, ${'not json'}, ${'[]'}, ${'null'}, ${'{}'}, ${1})`
      assert.isTrue(Option.isNone(yield* store.get({ lookup: 'lookup-a', provider: 'claude' })))
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:' }))),
  )

  it.effect('an update with a new fingerprint is stored over the old one', () =>
    Effect.gen(function* () {
      const sql = yield* migrate
      const store = makeProbeStore(sql)
      yield* store.put({ lookup: 'lookup-a', provider: 'claude', probe: stored })
      const updated = { ...stored, fingerprints: [{ path: '/opt/bin/claude', text: 'File:9999:1800000000000' }], state: { ...stored.state, version: '1.3.0' } }
      yield* store.put({ lookup: 'lookup-a', provider: 'claude', probe: updated })
      const found = Option.getOrThrow(yield* store.get({ lookup: 'lookup-a', provider: 'claude' }))
      assert.deepStrictEqual(found.fingerprints, updated.fingerprints)
      assert.deepStrictEqual(found.state.version, '1.3.0')
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:' }))),
  )
})
