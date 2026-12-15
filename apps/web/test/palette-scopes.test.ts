import { assert, describe, it } from '@effect/vitest'
import { detailLine } from '../src/web/views/palette-scopes.ts'

/** The muted line under a palette row: its own templates, and nothing the state's mark already says. */

describe("a palette row's muted line", () => {
  const over = { row: { project: '/Users/me/dev/notrecode', updatedAt: 1_700_000_000_000 }, now: 1_700_000_060_000 }

  it('reads the project name and the age, never a leading dot-path or the mark’s state word', () => {
    const detail = ['{project|name}', '{updatedAt|ago}']
    assert.match(detailLine(detail, over), /^notrecode · \d+[smhd]$/u)
  })

  it('keeps a scope whose templates say everything it wants (a backlog card) as it declared it', () => {
    assert.strictEqual(detailLine(['b:{id}', '{status|words}'], { row: { id: 'b-3', status: 'in-progress' }, now: 0 }), 'b:b-3 · In progress')
  })

  it('leads with the source, and falls back to the machine so an age never stands alone (council r4)', () => {
    const source = ['{project|name}', 'This machine']
    assert.strictEqual(detailLine(['{updatedAt|ago}'], over, source), 'notrecode · 1m')
    // No project: the row still says where it ran instead of a bare "now".
    assert.strictEqual(detailLine(['{updatedAt|ago}'], { row: { updatedAt: 1_700_000_059_000 }, now: 1_700_000_060_000 }, source), 'This machine · now')
  })

  it('drops a template whose field the row does not have, rather than leaving a separator behind', () => {
    assert.strictEqual(detailLine(['{missing}', '{status|words}'], { row: { status: 'todo' }, now: 0 }), 'Todo')
  })
})
