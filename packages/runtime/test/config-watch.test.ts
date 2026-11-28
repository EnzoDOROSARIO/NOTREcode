import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { watchTargetOf } from '../src/config-store.ts'

/**
 * Which directory a config watcher watches, decided without touching the disk. A project without `.maocode` is the
 * normal case: its `.maocode/profiles` has a parent nobody created, and watching that path only produced a WARN about a
 * directory the user then had to wonder about.
 */
describe('watchTargetOf', () => {
  it('watches the directory itself when it exists', () => {
    assert.deepStrictEqual(watchTargetOf({ directory: '/p/.maocode', parent: '/p', exists: true, parentExists: true }), Option.some('/p/.maocode'))
  })

  it('watches the parent while the directory is still to appear, the way a fresh installation home does', () => {
    assert.deepStrictEqual(watchTargetOf({ directory: '/home/.maocode', parent: '/home', exists: false, parentExists: true }), Option.some('/home'))
  })

  it('watches nothing when the parent is missing too, so a project without .maocode stays quiet', () => {
    assert.deepStrictEqual(watchTargetOf({ directory: '/p/.maocode/profiles', parent: '/p/.maocode', exists: false, parentExists: false }), Option.none())
  })

  it('watches nothing at a filesystem root', () => {
    assert.deepStrictEqual(watchTargetOf({ directory: '/', parent: '/', exists: false, parentExists: true }), Option.none())
  })
})
