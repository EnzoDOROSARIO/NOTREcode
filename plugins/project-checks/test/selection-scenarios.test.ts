import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Record } from 'effect'
import { Related } from '../src/related.ts'
import { budgeted } from '../src/test-budget.ts'
import { TestSelectCore } from '../src/test-select.ts'

/**
 * The selection scored on small edits, through all three steps a landing uses: what the record names, what `--related`
 * takes out, what the budget keeps. Each row says which tests its edit can turn red (`needed`) and which others still run
 * (`surplus`). A missing needed test is a hole in the gate; a longer `surplus` is a slower one, so a selector change that
 * alters either has to edit the row. The rows are the shapes of 50 real edits scored on 2026-12-23.
 */

const files = {
  'packages/lib/package.json': JSON.stringify({ name: '@notrecode/lib', exports: { '.': './src/index.ts' } }),
  'packages/lib/src/index.ts': `export { add } from './add.ts'\nexport { remove } from './remove.ts'\n`,
  'packages/lib/src/add.ts': `export interface Added { readonly count: number }\nexport const add = (count: number) => count + 1\n`,
  'packages/lib/src/remove.ts': `export const remove = (count: number) => count - 1\n`,
  'packages/lib/test/add.test.ts': `import { add } from '../src/add.ts'\nadd(1)\n`,
  'packages/lib/test/remove.test.ts': `import { remove } from '@notrecode/lib'\nremove(1)\n`,
  'packages/runtime/src/plugins.ts': `const names = ['alpha', 'beta']\nexport const boot = () => Promise.all(names.map(name => import(new URL(\`../../../plugins/\${name}/src/builtin.ts\`, import.meta.url).href)))\n`,
  'packages/runtime/test/boot.test.ts': `import { boot } from '../src/plugins.ts'\nawait boot()\n`,
  'packages/runtime/test/names.test.ts': `import { boot } from '../src/plugins.ts'\nexport const kind = typeof boot\n`,
  'plugins/alpha/src/builtin.ts': `import { turn } from './turn.ts'\nexport const plugin = { name: 'alpha', run: () => turn('go') }\n`,
  'plugins/alpha/src/turn.ts': `import { add } from '@notrecode/lib'\nexport const turn = (text: string) => \`\${text} \${add(1)}\`\n`,
  'plugins/alpha/test/turn.test.ts': `import { turn } from '../src/turn.ts'\nturn('go')\n`,
  'plugins/beta/src/builtin.ts': `export const plugin = { name: 'beta' }\n`,
  'plugins/beta/test/beta.test.ts': `import { plugin } from '../src/builtin.ts'\nexport const name = plugin.name\n`,
  'packages/late/package.json': JSON.stringify({ name: '@notrecode/late', exports: { './list': './src/list.ts' } }),
  'packages/late/src/list.ts': `export const list = () => ['one']\n`,
  'packages/late/src/show.ts': `import { list } from '@notrecode/late/list'\nexport const show = () => list().join()\n`,
  'packages/late/src/boot.ts': `import { list } from './list.ts'\nlist()\nexport const title = 'boot'\n`,
  'packages/late/test/latest.test.ts': `import { title } from '../src/boot.ts'\nexport const shown = title\n`,
  'packages/late/test/late.test.ts': `import { list } from '../src/list.ts'\nlist()\n`,
  'packages/late/test/later.test.ts': `import { show } from '../src/show.ts'\nshow()\n`,
  'packages/late/test/late-type.test.ts': `import type { list } from '../src/list.ts'\nexport type List = typeof list\n`,
  'plans/ledger.md': `| CP1 | open |\n`,
  'tooling/ledger/test/ledger.test.ts': `export const ledger = new URL('../../../plans/ledger.md', import.meta.url)\n`,
  'apps/page/test/page.system.test.ts': `export const screens = ['empty', 'full']\n`,
  'verification/test/screens.test.ts': `export const screens = new URL('../../apps/page/test/page.system.test.ts', import.meta.url)\n`,
  'tooling/queue/land.sh': `exit 124\n`,
  'tooling/queue/test/stub.sh': `. "$(dirname "$0")/../land.sh"\n`,
  'tooling/queue/test/land.test.ts': `import { ChildProcess } from 'effect/process'\nChildProcess.make('bash', [new URL('./stub.sh', import.meta.url).pathname])\n`,
} as const

type File = keyof typeof files

const boots: ReadonlyArray<File> = [
  'packages/runtime/src/plugins.ts',
  'plugins/alpha/src/builtin.ts',
  'plugins/alpha/src/turn.ts',
  'plugins/beta/src/builtin.ts',
  'packages/lib/src/index.ts',
  'packages/lib/src/add.ts',
  'packages/lib/src/remove.ts',
]

interface Recorded {
  readonly loaded: ReadonlyArray<File>
  readonly seconds: number
  readonly reads?: ReadonlyArray<File>
}

/** What each test loaded when it was recorded, and the seconds it took: the boots are the cheap ones, as on main. */
const tests = {
  'packages/lib/test/add.test.ts': { loaded: ['packages/lib/src/add.ts'], seconds: 3 },
  'packages/lib/test/remove.test.ts': {
    loaded: ['packages/lib/src/index.ts', 'packages/lib/src/add.ts', 'packages/lib/src/remove.ts'],
    seconds: 3,
  },
  'packages/runtime/test/boot.test.ts': { loaded: boots, seconds: 1 },
  'packages/runtime/test/names.test.ts': { loaded: boots, seconds: 1 },
  'plugins/alpha/test/turn.test.ts': {
    loaded: ['plugins/alpha/src/turn.ts', 'packages/lib/src/index.ts', 'packages/lib/src/add.ts', 'packages/lib/src/remove.ts'],
    seconds: 4,
  },
  'plugins/beta/test/beta.test.ts': { loaded: ['plugins/beta/src/builtin.ts'], seconds: 3 },
  // Recorded before their imports were written: the map keeps a known test's old row.
  'packages/late/test/late.test.ts': { loaded: [], seconds: 3 },
  'packages/late/test/latest.test.ts': { loaded: [], seconds: 3 },
  'packages/late/test/later.test.ts': { loaded: ['packages/late/src/show.ts'], seconds: 3 },
  'packages/late/test/late-type.test.ts': { loaded: [], seconds: 3 },
  'tooling/ledger/test/ledger.test.ts': { loaded: [], seconds: 3, reads: ['plans/ledger.md'] },
  'tooling/queue/test/land.test.ts': { loaded: [], seconds: 3 },
  'verification/test/screens.test.ts': { loaded: [], seconds: 3, reads: ['apps/page/test/page.system.test.ts'] },
} satisfies Readonly<Record<string, Recorded>>

interface Scenario {
  readonly edit: string
  readonly file: File
  readonly old: string
  readonly now: string
  readonly needed: ReadonlyArray<string>
  readonly surplus: ReadonlyArray<string>
  /** Seconds the unit run may take; without it everything selected fits. */
  readonly budget?: number
}

const scenarios: ReadonlyArray<Scenario> = [
  { edit: 'a test', file: 'plugins/beta/test/beta.test.ts', old: 'name =', now: 'label =', needed: ['beta'], surplus: [] },
  {
    edit: 'a plugin function',
    file: 'plugins/alpha/src/turn.ts',
    old: '${text} ',
    now: '${text}: ',
    needed: ['turn'],
    surplus: ['boot', 'names'],
  },
  {
    edit: 'what a plugin is at boot',
    file: 'plugins/alpha/src/builtin.ts',
    old: `'alpha'`,
    now: `'alfa'`,
    needed: ['boot'],
    surplus: ['names'],
  },
  {
    edit: 'a library function behind a barrel',
    file: 'packages/lib/src/add.ts',
    old: '+ 1',
    now: '+ 2',
    needed: ['add', 'turn'],
    surplus: ['boot', 'names'],
  },
  {
    edit: 'the same, on a budget the cheap boots would use up',
    file: 'packages/lib/src/add.ts',
    old: '+ 1',
    now: '+ 2',
    needed: ['add', 'turn'],
    surplus: [],
    budget: 7,
  },
  { edit: 'a type', file: 'packages/lib/src/add.ts', old: 'count: number }', now: 'total: number }', needed: [], surplus: [] },
  {
    edit: 'a module three tests lead to since they were recorded',
    file: 'packages/late/src/list.ts',
    old: `'one'`,
    now: `'two'`,
    needed: ['late', 'later', 'latest'],
    surplus: [],
  },
  { edit: 'a document a test reads', file: 'plans/ledger.md', old: 'CP1', now: 'CP2', needed: ['ledger'], surplus: [] },
  { edit: 'a system test a unit test reads', file: 'apps/page/test/page.system.test.ts', old: 'full', now: 'busy', needed: ['screens'], surplus: [] },
  { edit: 'a script a test starts through a stub', file: 'tooling/queue/land.sh', old: '124', now: '125', needed: ['land'], surplus: [] },
]

const universe = Object.keys(tests)
const modules = Object.keys(files).filter(file => file.endsWith('.ts'))
const record = JSON.stringify({
  projects: {
    unit: {
      modules,
      files: Record.map(tests, (test, file) => ({ deps: [file, ...test.loaded].map(dep => modules.indexOf(dep)) })),
    },
  },
})
const trace = JSON.stringify({
  version: 1,
  files: Record.map(tests, (test: Recorded) => ({ read: test.reads ?? [], listed: [], probed: [] })),
})
const seconds = new Map(Object.entries(tests).map(([file, test]) => [file, test.seconds]))
const short = (file: string) => file.slice(file.lastIndexOf('/') + 1, -'.test.ts'.length)

/** The tests a landing of this one edit runs. */
const run = Effect.fnUntraced(function* (root: string, scenario: Scenario) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const before = files[scenario.file]
  const after = before.replace(scenario.old, () => scenario.now)
  assert.notStrictEqual(after, before, `${scenario.edit}: the old text is not in ${scenario.file}`)
  const text = (file: string) => Effect.orElseSucceed(fs.readFileString(path.resolve(root, file)), () => '')
  const base = (file: string) => Effect.succeed(Record.get<string, string>(files, file))
  yield* fs.writeFileString(path.join(root, scenario.file), after)
  const selection = yield* TestSelectCore.answer({
    root,
    changes: [{ status: 'M', path: scenario.file }],
    records: yield* TestSelectCore.foldRecords({ cwd: root, texts: [record] }),
    traces: TestSelectCore.foldTraces({ merged: Option.some(trace), files: [] }),
    universe: Effect.succeed(universe),
    text,
    after: file => Effect.asSome(text(file)),
    before: base,
  })
  assert.strictEqual(selection._tag, 'Selected', scenario.edit)
  if (selection._tag !== 'Selected') return []
  const related = yield* Related.withoutUnrelated({
    root,
    selection,
    loaded: new Map(Object.entries(tests).map(([file, test]) => [file, test.loaded])),
    before: base,
    secondsOf: file => seconds.get(file) ?? 3,
  })
  const kept = yield* budgeted({
    selection: related,
    redBefore: new Set(),
    changed: [scenario.file],
    durations: { seconds, unknownSeconds: 3 },
    budgetSeconds: scenario.budget ?? 900,
    maxFileSeconds: 90,
    fileOverheadSeconds: 0,
    text,
  })
  yield* fs.writeFileString(path.join(root, scenario.file), before)

  return kept.files.map(short)
})

describe('the selection on small edits', () => {
  it.effect('runs every test an edit can turn red, and no more others than its row allows', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'selection-scenarios-' })
      for (const [file, contents] of Object.entries(files)) {
        yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
        yield* fs.writeFileString(path.join(root, file), contents)
      }
      const scored = yield* Effect.forEach(scenarios, scenario =>
        Effect.map(run(root, scenario), ran => ({
          edit: scenario.edit,
          missed: scenario.needed.filter(test => !ran.includes(test)),
          surplus: ran.filter(test => !scenario.needed.includes(test)).toSorted(),
        })),
      )
      assert.deepStrictEqual(
        scored,
        scenarios.map(({ edit, surplus }) => ({ edit, missed: [], surplus: [...surplus] })),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
