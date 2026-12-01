import { assert, it } from '@effect/vitest'
import { requiredPlugins } from '../src/manifest.ts'
import { teamBuiltin } from '../src/team-builtin.ts'

it('team requires the plugins its visibility calls', () => {
  assert.includeMembers(
    requiredPlugins(teamBuiltin().manifest ?? {}).map(each => each.id),
    ['threads', 'members', 'federation'],
  )
})
