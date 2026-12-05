import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { UiContribution, type ThemeContribution } from '../src/ui.ts'

/** A theme a plugin contributes: dshfiles' colour roles per scheme, where it comes from, and an optional decoration. */

const roles = {
  bg: '#0b1d26',
  panel: '#10242e',
  raised: '#152b36',
  selected: '#1b323d',
  line: '#213842',
  border: '#2b434e',
  borderStrong: '#3c5560',
  strong: '#5d7883',
  faint: '#87a2ad',
  muted: '#9db6c0',
  text: '#e3f1f6',
  accent: '#5fc4dd',
  onAccent: '#0b1d26',
  success: '#65c67d',
  warning: '#dca331',
  danger: '#fa8880',
  info: '#6ab6f0',
}

const nightReef: ThemeContribution = {
  _tag: 'Theme',
  plugin: 'themes',
  id: 'night-reef',
  title: 'Night Reef',
  description: 'Coral and drifting light under a dark sea.',
  provenance: { source: 'dshfiles ui-styles gallery; scene from anthropics/claude-plugins-official theme-examples', license: 'MIT; scene Apache-2.0' },
  dark: { colors: roles, decoration: { module: '@maocode/themes/theme/scene', name: 'night-reef', moves: true } },
}

const decode = Schema.decodeUnknownResult(UiContribution)

describe('Theme contribution', () => {
  it('is a UI contribution any client decodes', () => {
    assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(nightReef), nightReef)
  })

  it('needs at least one scheme', () => {
    const { dark: _dark, ...none } = nightReef
    assert.isTrue(decode(none)._tag === 'Failure')
  })

  it('takes opaque #rrggbb colours for every role', () => {
    assert.isTrue(decode({ ...nightReef, dark: { colors: { ...roles, accent: 'red' } } })._tag === 'Failure')
    const { info: _info, ...missing } = roles
    assert.isTrue(decode({ ...nightReef, dark: { colors: missing } })._tag === 'Failure')
  })

  it('names itself with an id a selector can carry, and says where it comes from', () => {
    assert.isTrue(decode({ ...nightReef, id: 'Night Reef' })._tag === 'Failure')
    const { provenance: _provenance, ...anonymous } = nightReef
    assert.isTrue(decode(anonymous)._tag === 'Failure')
  })
})
