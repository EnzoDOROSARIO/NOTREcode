import { describe, expectTypeOf, it } from 'vitest'
import type { RuntimeInfo } from '@notrecode/runtime'
import { statusLines } from '../src/repl-loop.ts'

/**
 * The CLI's hand-written commands call operations by their contract, not by operation id and a local shape: a field a
 * contract renames then breaks this repository at typecheck, where a local `Schema.Struct` (or `Schema.Unknown`) accepted
 * any answer and left the disagreement to a person reading a status line. Each assertion below names one command whose
 * answer it used to guess.
 */
describe('a hand-written command reads its operation by contract', () => {
  it('the REPL `/status` renders a `runtime.info` answer, not a local shape', () => {
    // `runtime.info` answers `RuntimeInfo` (packages/runtime/src/runtime-plugin.ts); `approvals` is the field a local
    // `Schema.Struct({ …, approvals: Schema.String })` widened, so a renamed or narrowed contract field failed nowhere.
    expectTypeOf(statusLines).parameter(0).toEqualTypeOf<RuntimeInfo>()
    expectTypeOf(statusLines).returns.toEqualTypeOf<ReadonlyArray<string>>()
  })
})
