import { assert, describe, it } from '@effect/vitest'
import memoryScreen from '../src/tui/memory.ts'

/**
 * The Memory screen's order (`plugins/memory/src/tui/memory.ts`): the scope, then the newest note first. Two notes that
 * carry the same millisecond, as notes written in one turn can, stay as `memory.list` answered them: the last written
 * first. Only the store knows which one that is, so the screen has no rule of its own for a tie.
 */

const at = 1_764_000_000_000

/** One note as `memory.list` sends it, the fields the screen decodes. */
const note = (input: { readonly id: string; readonly text: string; readonly createdAt: number; readonly scope?: string }) => ({
  id: input.id,
  scope: input.scope ?? 'project',
  kind: 'project',
  text: input.text,
  tags: [],
  project: 'notrecode',
  thread: null,
  redactions: 0,
  createdAt: input.createdAt,
})

const antislop = note({ id: 'note-antislop', text: 'Never reach for `as unknown as`.', createdAt: at })
const reference = note({ id: 'note-reference', text: 'The Effect 4.1 reference checkout is ~/.references/effect-4.1.0.', createdAt: at })

/** What the frame draws, in order: the labels of the note rows, without the Review hint the list ends with. */
const labels = (output: ReadonlyArray<ReturnType<typeof note>>) =>
  memoryScreen
    .rows(output)
    .map(row => row.label)
    .filter(label => label.startsWith('◇ '))

describe('the Memory screen draws the newest note first', () => {
  it('notes of the same millisecond stay in the order the list answered them', () => {
    const effect = '◇ The Effect 4.1 reference checkout is ~/.references/effect-4.1.0.'
    const never = '◇ Never reach for `as unknown as`.'
    assert.deepStrictEqual(labels([antislop, reference]), [never, effect])
    assert.deepStrictEqual(labels([reference, antislop]), [effect, never])
  })

  it('the newest note first once their milliseconds differ', () => {
    const older = note({ id: 'note-older', text: 'An older note in the same scope.', createdAt: at - 60_000 })
    assert.deepStrictEqual(
      labels([older, antislop]),
      ['◇ Never reach for `as unknown as`.', '◇ An older note in the same scope.'],
      'a minute decides it, whichever the list answered first',
    )
  })
})
