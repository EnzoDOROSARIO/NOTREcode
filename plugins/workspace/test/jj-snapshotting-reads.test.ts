import { assert, describe, it } from '@effect/vitest'
import { readsOnly } from '../src/jj.ts'

/**
 * No jj command that opens the repository is a pure read: without `--ignore-working-copy` it snapshots the working copy
 * and imports git refs before it answers, `bookmark list` as much as `log`, so a killed one leaves the repository half-written exactly as a fetch does.
 * They count as reads only when the snapshot is skipped; everything else runs to its end under its own deadline.
 */
describe('which jj commands only read', () => {
  it('a log, a diff, a status or a show that takes the snapshot writes, so it runs to its own end', () => {
    assert.isFalse(readsOnly(['log', '--no-graph', '-r', '@']))
    assert.isFalse(readsOnly(['status']))
    assert.isFalse(readsOnly(['diff', '--summary']))
    assert.isFalse(readsOnly(['show', '-r', '@', '-T', 'commit_id']))
  })

  it('so does a list that takes the snapshot, and adding a remote is never a read', () => {
    for (const list of [
      ['bookmark', 'list'],
      ['workspace', 'list'],
      ['git', 'remote', 'list'],
      ['file', 'list'],
    ]) {
      assert.isFalse(readsOnly(list), list.join(' '))
      assert.isTrue(readsOnly(list, { ignoreWorkingCopy: true }), list.join(' '))
    }
    assert.isFalse(readsOnly(['git', 'remote', 'add', 'upstream', 'url'], { ignoreWorkingCopy: true }))
  })

  it('the same read told to skip the snapshot only reads, and stays the caller’s to cut', () => {
    assert.isTrue(readsOnly(['log', '--no-graph', '--ignore-working-copy', '-r', '@']))
    assert.isTrue(readsOnly(['log', '--no-graph', '-r', '@'], { ignoreWorkingCopy: true }))
    assert.isTrue(readsOnly(['status'], { ignoreWorkingCopy: true }))
    assert.isTrue(readsOnly(['interdiff', '--summary', '--from', 'a', '--to', 'b'], { ignoreWorkingCopy: true }))
  })
})
