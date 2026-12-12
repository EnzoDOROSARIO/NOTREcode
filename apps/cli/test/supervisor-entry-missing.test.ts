import { assert, it } from '@effect/vitest'
import { supervisorEntryOf } from '../src/supervisor-entry.ts'

it('names the plugin needed by a missing supervisor', () => {
  assert.throws(() => supervisorEntryOf(new Map()), /notre plugins enable processes/)
})
