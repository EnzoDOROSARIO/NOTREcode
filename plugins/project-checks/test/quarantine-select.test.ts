import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { expect } from 'vitest'
import { QuarantineSelect } from '../src/test-select.ts'

const { path: quarantinePath, released: quarantineReleased } = QuarantineSelect

/**
 * `tooling/quarantine/quarantine.json` decides which test files the `unit` project collects, so the record names it as an
 * input and a gate that touched it used to run the whole project (owner target, 2026-12-13: a tooling edit selects its
 * own dependents). The move an edit makes is the answer: the files it releases must run, the ones it quarantines leave the
 * project for the `quarantine` job, and a list nobody can parse stays the toolchain — nothing can name its readers.
 */

const list = (files: ReadonlyArray<string>) =>
  JSON.stringify({ entries: files.map(file => ({ file, name: null, owner: 'web-ux lead', since: '2026-12-11', reason: 'r', issue: 'x' })) })

describe('quarantineReleased', () => {
  it('names the file an edit released: it rejoins the unit project and must run', () => {
    const move = Option.getOrThrow(quarantineReleased({ before: Option.some(list(['a.test.ts', 'b.test.ts'])), after: Option.some(list(['b.test.ts'])) }))
    assert.deepStrictEqual(move.released, ['a.test.ts'])
    assert.deepStrictEqual(move.quarantined, [])
  })

  it('names the file an edit quarantined: it leaves the unit project for the quarantine job', () => {
    const move = Option.getOrThrow(quarantineReleased({ before: Option.some(list(['a.test.ts'])), after: Option.some(list(['a.test.ts', 'b.test.ts'])) }))
    assert.deepStrictEqual(move.quarantined, ['b.test.ts'])
    assert.deepStrictEqual(move.released, [])
  })

  it('reads an entry edit (a reason, an owner, a date) as no move at all', () => {
    const move = Option.getOrThrow(quarantineReleased({ before: Option.some(list(['a.test.ts'])), after: Option.some(list(['a.test.ts'])) }))
    assert.deepStrictEqual(move, { released: [], quarantined: [] })
  })

  it('answers nothing for a list nobody can parse: that stays the toolchain', () => {
    assert.isTrue(Option.isNone(quarantineReleased({ before: Option.some(list(['a.test.ts'])), after: Option.some('{ not json') })))
    assert.isTrue(Option.isNone(quarantineReleased({ before: Option.some(list(['a.test.ts'])), after: Option.some('{"entries":[{"name":null}]}') })))
  })

  it('is the file vitest.config.ts reads', () => {
    expect(quarantinePath).toBe('tooling/quarantine/quarantine.json')
  })
})
