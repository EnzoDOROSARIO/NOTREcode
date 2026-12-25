import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { JoinedOperations } from '../src/joined-operations.ts'
import { TestSelectCore } from '../src/test-select.ts'

/**
 * A plugin that adds a check to the doctor changes the answer of every test that asks the doctor, and no import says so:
 * on 2026-12-25 such a landing left both of those tests to main, where they were red.
 */

const guard = 'plugins/workspace/src/fetch-guard.ts'
const plugin = 'plugins/workspace/src/plugin.ts'
const asks = 'plugins/doctor/test/doctor.test.ts'
const lists = 'plugins/doctor/test/tools.test.ts'

const joins = (name: string, source: string) =>
  `import { contribute } from '@notrecode/kernel/contribution'\nimport { ${name} } from '${source}'\nexport const added = contribute(${name.split(' ').at(-1) ?? ''}).finalize({ name: 'fetch' })\n`

const checkout = new Map([
  ['packages/contracts/package.json', JSON.stringify({ name: '@notrecode/contracts', exports: { './*': './src/*.ts' } })],
  ['packages/contracts/src/doctor.ts', `export { doctorRun } from './doctor-operation.ts'\n`],
  ['packages/contracts/src/doctor-operation.ts', `export const doctorRun = defineOperation({\n  id: 'doctor.run',\n  kind: 'query',\n})\n`],
  ['plugins/doctor/test/boot.gen.json', JSON.stringify({ 'test/doctor.test.ts': ['doctor.run', 'tools.list'], 'test/tools.test.ts': ['tools.list'] })],
  [plugin, `import { added } from './fetch-guard.ts'\nexport const all = [added]\n`],
])
const contract = '@notrecode/contracts/doctor'

const of = (edits: ReadonlyArray<{ readonly path: string; readonly before?: string; readonly after?: string }>) =>
  Effect.map(
    JoinedOperations.of({
      edits: edits.map(({ path, before, after }) => ({ path, before: Option.fromUndefinedOr(before), after: Option.fromUndefinedOr(after) })),
      text: path => Effect.succeed(Option.fromUndefinedOr(checkout.get(path))),
    }),
    ids => [...ids],
  )

describe('the operations a change joins or leaves', () => {
  it.effect('names the operation of a contribution that is added or gone, through a contract and its re-export', () =>
    Effect.gen(function* () {
      const text = joins('doctorRun', contract)
      assert.deepStrictEqual(yield* of([{ path: guard, after: text }]), ['doctor.run'])
      assert.deepStrictEqual(yield* of([{ path: guard, before: text }]), ['doctor.run'])
      assert.deepStrictEqual(yield* of([{ path: guard, after: joins('doctorRun as ask', contract) }]), ['doctor.run'])
    }),
  )

  it.effect('names a second contribution to an operation the file already joined', () =>
    Effect.gen(function* () {
      const text = joins('doctorRun', contract)
      assert.deepStrictEqual(yield* of([{ path: guard, before: text, after: `${text}export const second = contribute(doctorRun).finalize({})\n` }]), [
        'doctor.run',
      ])
    }),
  )

  it.effect('names nothing for a contribution that stays, one that moved to another file, or a name nothing defines', () =>
    Effect.gen(function* () {
      const text = joins('doctorRun', contract)
      assert.deepStrictEqual(yield* of([{ path: guard, before: text, after: `${text}// more\n` }]), [])
      assert.deepStrictEqual(
        yield* of([
          { path: guard, after: text },
          { path: plugin, before: text, after: '' },
        ]),
        [],
      )
      assert.deepStrictEqual(yield* of([{ path: guard, after: joins('gone', contract) }]), [])
      assert.deepStrictEqual(yield* of([{ path: guard, after: joins('doctorRun', '@notrecode/nowhere/doctor') }]), [])
    }),
  )

  it.effect('selects the test that calls the operation, says why, and leaves the one that does not', () =>
    Effect.gen(function* () {
      const modules = [asks, lists, plugin]
      const record = JSON.stringify({ projects: { unit: { modules, files: { [asks]: { deps: [0, 2] }, [lists]: { deps: [1] } } } } })
      const now = new Map([...checkout, [guard, joins('doctorRun', contract)]])
      const read = (from: ReadonlyMap<string, string>) => (file: string) => Effect.succeed(Option.fromUndefinedOr(from.get(file)))
      const selection = yield* TestSelectCore.answer({
        root: '/checkout',
        changes: [
          { status: 'A', path: guard },
          { status: 'M', path: plugin },
        ],
        records: yield* TestSelectCore.foldRecords({ cwd: '/checkout', texts: [record] }),
        traces: Option.none(),
        universe: Effect.succeed([asks, lists]),
        text: () => Effect.succeed(''),
        before: read(new Map([...checkout, [plugin, 'export const all = []\n']])),
        after: read(now),
      }).pipe(Effect.provide(NodeServices.layer))
      if (selection._tag !== 'Selected') return assert.fail(selection._tag)
      assert.include(selection.why?.[asks] ?? [], 'joins doctor.run')
      assert.notInclude(selection.files, lists)
    }),
  )
})
