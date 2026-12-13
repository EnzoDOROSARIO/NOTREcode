import { assert, describe, it } from '@effect/vitest'
import { defaultOperationRights } from '@notrecode/members'
import { expand } from './distributed-operations.ts'

/**
 * The portals family's permission model (portals plan §2.3, §7, lead decision 8), pinned as data: a guest gets exactly
 * the two reads a browser needs, opening/closing/extending needs `manage`, the audit is `@admin`, and `portals.connect`
 * is in no group at all — every carrier calls it internally as the viewer, so it must never be a client-callable tool.
 * Editing any list here is a permission change, not a feature.
 */
const portals = [
  'portals.open',
  'portals.close',
  'portals.extend',
  'portals.list',
  'portals.audit',
  'portals.ticket',
  'portals.link',
  'portals.connect',
] as const

const portalsIn = (operations: ReadonlyArray<string>) => operations.filter(operation => operation.startsWith('portals.'))

describe('portals exposure', () => {
  it('gives a guest exactly the two portals reads its thread panel and browser need', () => {
    assert.deepStrictEqual(portalsIn([...expand(['@guest'])]).sort(), ['portals.list', 'portals.ticket'])
    assert.includeMembers([...expand(['@default', '@ui'])], ['portals.list', 'portals.ticket'], 'a guest is never the only route')
  })

  it('serves the manager family to a full client (@ui), and the audit to @admin only', () => {
    assert.deepStrictEqual(portalsIn([...expand(['@ui'])]).sort(), [
      'portals.close',
      'portals.extend',
      'portals.link',
      'portals.list',
      'portals.open',
      'portals.ticket',
    ])
    assert.deepStrictEqual(portalsIn([...expand(['@admin'])]), ['portals.audit'])
    assert.deepStrictEqual(portalsIn([...expand(['@default'])]), [], 'a @default token reaches no portal operation: the panel needs @ui')
    for (const operation of ['portals.audit', 'portals.connect']) assert.notInclude([...expand(['@ui'])], operation, `${operation} is not a UI read`)
  })

  it('keeps portals.connect in no group: every carrier calls it as the viewer, nobody calls it as a client', () => {
    const served = expand(['@default', '@ui', '@admin', '@guest'])
    assert.notInclude(served, 'portals.connect')
    for (const operations of [expand(['@default']), expand(['@ui']), expand(['@admin']), expand(['@guest'])])
      assert.notInclude([...operations], 'portals.connect')
    assert.includeMembers(
      [...served],
      portals.filter(operation => operation !== 'portals.connect'),
    )
  })

  it('keeps portals.attach out of every group: it serves a listener on this machine, which only the local CLI does', () => {
    for (const operations of [expand(['@default']), expand(['@ui']), expand(['@admin']), expand(['@guest'])])
      assert.notInclude([...operations], 'portals.attach', 'attach serves this machine, never a caller elsewhere')
  })

  it('gates the family with the members rights the plan names: manage to open, close, extend and audit; read to the rest', () => {
    assert.deepStrictEqual(
      Object.entries(defaultOperationRights).filter(([operation]) => operation.startsWith('portals.')),
      [
        ['portals.open', 'manage'],
        ['portals.close', 'manage'],
        ['portals.extend', 'manage'],
        ['portals.audit', 'manage'],
        ['portals.list', 'read'],
        ['portals.ticket', 'read'],
        ['portals.link', 'read'],
        ['portals.connect', 'read'],
      ],
    )
  })
})
