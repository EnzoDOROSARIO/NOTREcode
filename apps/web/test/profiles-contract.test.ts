import { assert, describe, it } from '@effect/vitest'
import { expectTypeOf } from 'vitest'
import type { ProfileList as ContractProfileList, ProfileRow as ContractProfileRow } from '../../../plugins/config/src/profile-contracts.ts'
import type { ProfileList, ProfileRow } from '../src/web/views/profiles-component.ts'

/**
 * The profile view decodes `profiles.list` and `profiles.get` itself, by operation id, because the config plugin's
 * profile contracts import the runtime and the page cannot carry it (`profiles-component.ts`). These pins keep that
 * mirror honest: each one compiles only while the field the view renders still exists in `ProfileRow`/`ProfileList` of
 * `plugins/config/src/profile-contracts.ts` with the same type, so a renamed, retyped or dropped field fails
 * `node --run typecheck` here and nothing else has to notice (audit web-7).
 */

describe('the web profile view reads the config profile contract', () => {
  it('every field the view renders keeps its name and type in the contract', () => {
    expectTypeOf<ProfileRow['name']>().toEqualTypeOf<ContractProfileRow['name']>()
    expectTypeOf<ProfileRow['description']>().toEqualTypeOf<ContractProfileRow['description']>()
    // Where a profile is stored: `sourceText` words `builtin`, `project` and the rest, so a source this build does not
    // know must not typecheck as "in your home".
    expectTypeOf<ProfileRow['source']>().toEqualTypeOf<ContractProfileRow['source']>()
    expectTypeOf<ProfileRow['shadowed']>().toEqualTypeOf<ContractProfileRow['shadowed']>()
    expectTypeOf<ProfileRow['active']>().toEqualTypeOf<ContractProfileRow['active']>()
    // Why the active profile is the active one: `selectedByText` words each tag, and an unknown tag shows itself.
    expectTypeOf<NonNullable<ProfileList['active']>['selectedBy']>().toEqualTypeOf<NonNullable<ContractProfileList['active']>['selectedBy']>()
    assert.ok(true)
  })
})
