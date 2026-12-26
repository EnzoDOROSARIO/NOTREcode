import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { DisplayChoice, resolveListDisplay } from '../src/ui/list-display.ts'

/**
 * The installation's `threads.listDisplay` and the device's Display choices resolve field by field: what this device
 * chose wins, then the installation's default, then today's list.
 */

const defaults = {
  dense: true,
  modelLogos: true,
  modelNames: false,
  expandSubagents: true,
  runningSubagentsOnly: true,
  creators: true,
  presence: true,
  hereNow: true,
  projectIcon: false,
  projectName: false,
  filterRow: true,
  largeIcon: false,
  quietHead: false,
} as const

const choice = (value: Record<string, boolean>): DisplayChoice => Schema.decodeUnknownSync(DisplayChoice)(value)

const fields: ReadonlyArray<keyof typeof defaults> = [
  'dense',
  'modelLogos',
  'modelNames',
  'expandSubagents',
  'runningSubagentsOnly',
  'creators',
  'presence',
  'hereNow',
  'projectIcon',
  'projectName',
  'filterRow',
  'largeIcon',
  'quietHead',
]

describe('the thread list Display resolution', () => {
  it('resolves every field: device choice, then the installation’s listDisplay, then today’s default', () => {
    for (const field of fields) {
      const fallback = defaults[field]
      const flipped = !fallback
      assert.strictEqual(resolveListDisplay({}, {})[field], fallback, `${field} falls back to today’s default`)
      assert.strictEqual(
        resolveListDisplay(choice({ [field]: flipped }), {})[field],
        flipped,
        `${field}: the installation’s default applies when the device chose nothing`,
      )
      assert.strictEqual(
        resolveListDisplay(choice({ [field]: fallback }), choice({ [field]: flipped }))[field],
        flipped,
        `${field}: the device’s choice wins over the installation’s default`,
      )
    }
  })
})
