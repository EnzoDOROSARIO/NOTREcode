import { assert, describe, it } from '@effect/vitest'
import { boundedOutput } from '@notrecode/kernel/bounded-output'
import type { FileChange } from '../src/contracts.ts'
import { clipPatch, defaultMaxPatchBytes, diffFiles } from '../src/patch.ts'

const encoder = new TextEncoder()

/**
 * A preview is cut to a byte bound, so the budget is UTF-8 bytes while a string's `length` counts UTF-16 units. Any
 * fixture with a non-ASCII character in it is therefore bounded by the byte count, never by `.length`.
 */
const bytes = (value: string): number => encoder.encode(value).length

/** One file's `--git` unified section, ending in the newline the next file's header follows. */
const section = (path: string, added: string): string => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old line\n+${added}\n`

/**
 * What the jj and git runners keep of a larger patch: their bound's own text, the count of what it dropped, and the tail.
 * Built through `boundedOutput` so the marker is the contract's, never a string this file made up.
 */
const runnerTail = (patch: string, maxBytes: number): string => boundedOutput({ maxBytes }).decode([encoder.encode(patch)])

const changes = (...paths: ReadonlyArray<string>): ReadonlyArray<FileChange> => paths.map(path => ({ path, change: 'modified' as const }))

/** Each file's counts as `[path, additions, deletions]`, so a dropped file reads as null counts rather than absent. */
const counted = (patch: string, ...paths: ReadonlyArray<string>) => diffFiles(changes(...paths), patch).map(file => [file.path, file.additions, file.deletions])

describe('clipPatch', () => {
  it('keeps nothing of a runner tail that holds no whole file', () => {
    // The bound dropped this file's header with the head: what is left is the middle of one hunk.
    const tail = runnerTail(section('big.txt', 'one short line'), 40)
    assert.isTrue(tail.startsWith('… ('), 'the fixture is a real runner tail')
    assert.notInclude(tail, 'diff --git ')
    const clipped = clipPatch(tail, defaultMaxPatchBytes)
    assert.strictEqual(clipped.patch, '', 'no file is whole, so the preview carries none of it')
    assert.isTrue(clipped.truncated)
    assert.deepStrictEqual(counted(clipped.patch, 'big.txt'), [['big.txt', null, null]])
  })

  it('compares the budget in UTF-8 bytes, not UTF-16 units', () => {
    const wide = section('notes/ünïcode.txt', 'é'.repeat(400))
    const patch = wide + section('later.txt', 'ok')
    const budget = patch.length
    assert.isAbove(bytes(patch), budget, 'the whole patch fits the budget in UTF-16 units but not in bytes')
    const clipped = clipPatch(patch, budget)
    assert.notInclude(clipped.patch, 'notes/ünïcode.txt', 'the first section does not fit in bytes, so it is not shown')
    assert.strictEqual(clipped.patch, '')
    assert.isTrue(clipped.truncated)
  })

  it('cuts before a wide section the budget only holds in UTF-16 units', () => {
    const head = section('head.txt', 'plain ascii')
    const wide = section('wide.txt', 'é'.repeat(300))
    const patch = head + wide
    const clipped = clipPatch(patch, patch.length)
    assert.strictEqual(clipped.patch, head, 'the ascii section fits in bytes and the wide one does not')
    assert.isTrue(clipped.truncated)
    assert.deepStrictEqual(counted(clipped.patch, 'head.txt', 'wide.txt'), [
      ['head.txt', 1, 1],
      ['wide.txt', null, null],
    ])
  })

  it('drops the clipped head and keeps every file that follows it whole', () => {
    const partial = section('dropped.txt', 'x'.repeat(200))
    const patch = partial + section('kept.txt', 'one') + section('also.txt', 'two')
    // Keep the last 20 bytes of the dropped file, then both whole sections.
    const tail = runnerTail(patch, section('kept.txt', 'one').length + section('also.txt', 'two').length + 20)
    assert.isTrue(tail.startsWith('… ('), 'the fixture is a real runner tail')
    const clipped = clipPatch(tail, defaultMaxPatchBytes)
    assert.strictEqual(clipped.patch, section('kept.txt', 'one') + section('also.txt', 'two'))
    assert.isTrue(clipped.truncated)
    assert.deepStrictEqual(counted(clipped.patch, 'dropped.txt', 'kept.txt', 'also.txt'), [
      ['dropped.txt', null, null],
      ['kept.txt', 1, 1],
      ['also.txt', 1, 1],
    ])
  })

  it('keeps two whole sections that fit the budget exactly', () => {
    const patch = section('a.txt', 'one') + section('b.txt', 'two')
    const clipped = clipPatch(patch, bytes(patch))
    assert.strictEqual(clipped.patch, patch, 'the last byte still fits')
    assert.isFalse(clipped.truncated)
    assert.deepStrictEqual(counted(clipped.patch, 'a.txt', 'b.txt'), [
      ['a.txt', 1, 1],
      ['b.txt', 1, 1],
    ])
  })

  it('keeps the last whole section that fits and nulls the counts past it', () => {
    const a = section('a.txt', 'one')
    const b = section('b.txt', 'two')
    const patch = a + b + section('c.txt', 'three')
    const clipped = clipPatch(patch, bytes(a + b))
    assert.strictEqual(clipped.patch, a + b)
    assert.isTrue(clipped.truncated)
    assert.deepStrictEqual(counted(clipped.patch, 'a.txt', 'b.txt', 'c.txt'), [
      ['a.txt', 1, 1],
      ['b.txt', 1, 1],
      ['c.txt', null, null],
    ])
  })

  it('answers a small patch untouched', () => {
    const patch = section('a.txt', 'one')
    assert.deepStrictEqual(clipPatch(patch, defaultMaxPatchBytes), { patch, truncated: false })
    assert.deepStrictEqual(clipPatch('', defaultMaxPatchBytes), { patch: '', truncated: false })
  })
})
