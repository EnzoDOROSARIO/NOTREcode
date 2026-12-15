import { Effect, FileSystem, Path, Record, Schema, Stream, type Types } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** One scripted model turn of a dry run: tool calls, or a final text. */
interface DryTurn {
  readonly toolCalls?: ReadonlyArray<{ readonly name: string; readonly params: typeof Schema.Json.Type }>
  readonly text?: string
}

interface CheckResult {
  readonly ok: boolean
  readonly detail: string
}

interface TaskWorkspace {
  readonly read: (file: string) => Effect.Effect<string | undefined>
  /** Runs `node <args>` in the workspace and returns its exit code. */
  readonly node: (args: ReadonlyArray<string>) => Effect.Effect<number>
}

const taskCategories = ['multi-file-edit', 'fix-test', 'refactor', 'aggregation'] as const
type TaskCategory = (typeof taskCategories)[number]

export interface EvalTask {
  readonly id: string
  readonly category: TaskCategory
  readonly prompt: string
  readonly files: Record.ReadonlyRecord<string, string>
  readonly check: (workspace: TaskWorkspace) => Effect.Effect<CheckResult>
  /** What a scripted model does in each mode, so a dry run exercises the whole pipeline without a provider. */
  readonly dry: { readonly tools: ReadonlyArray<DryTurn>; readonly codemode: ReadonlyArray<DryTurn> }
}

const done = (text: string): DryTurn => ({ text })
const calls = (...toolCalls: ReadonlyArray<{ readonly name: string; readonly params: typeof Schema.Json.Type }>): DryTurn => ({ toolCalls })
const program = (code: string): DryTurn => calls({ name: 'codemode_run', params: { code } })

const pass = (detail: string): CheckResult => ({ ok: true, detail })
const fail = (detail: string): CheckResult => ({ ok: false, detail })

/** Program helper every dry codemode script starts with: fs.read numbers its lines (`N: text`). */
const bodyHelper = "const body = (file: { content: string }) => file.content.split('\\n').map(line => line.replace(/^\\d+: /, '')).join('\\n')\n"

const range = (count: number) => Array.from({ length: count }, (_, index) => index)
const pad = (value: number) => String(value).padStart(2, '0')

// 1. Multi-file edit: rename a function across its definition, imports and calls.
const renameFiles = {
  'package.json': '{ "type": "module" }\n',
  'src/pricing.js': 'export const calcTotal = items => items.reduce((sum, item) => sum + item.price * item.qty, 0)\n',
  'src/cart.js': "import { calcTotal } from './pricing.js'\n\nexport const cartTotal = cart => calcTotal(cart.items)\n",
  'src/invoice.js':
    "import { calcTotal } from './pricing.js'\n\nexport const invoiceLine = invoice => `Total: ${calcTotal(invoice.items)}`\nexport const invoiceTax = invoice => calcTotal(invoice.items) * 0.2\n",
  'src/report.js': "import { calcTotal } from './pricing.js'\n\nexport const report = orders => orders.map(order => calcTotal(order.items))\n",
} satisfies Record.ReadonlyRecord<string, string>
const renamed = ['src/pricing.js', 'src/cart.js', 'src/invoice.js', 'src/report.js']

const renameFunction: EvalTask = {
  id: 'rename-function',
  category: 'multi-file-edit',
  prompt: 'Rename the function `calcTotal` to `computeTotal` everywhere under src/: its definition, every import and every call.',
  files: renameFiles,
  check: workspace =>
    Effect.gen(function* () {
      const texts = yield* Effect.forEach(renamed, file => workspace.read(file))

      if (texts.some(text => text === undefined || text.includes('calcTotal'))) return fail('calcTotal is still referenced')
      if (texts.some(text => !(text ?? '').includes('computeTotal'))) return fail('a file lost its computeTotal reference')
      return pass('renamed in 4 files')
    }),
  dry: {
    tools: [
      calls({ name: 'fs_grep', params: { pattern: 'calcTotal', path: 'src' } }),
      calls(...renamed.map(path => ({ name: 'fs_read', params: { path } }))),
      calls(...renamed.map(path => ({ name: 'fs_edit', params: { path, edits: [{ old: 'calcTotal', new: 'computeTotal', replaceAll: true }] } }))),
      done('Renamed calcTotal to computeTotal in 4 files.'),
    ],
    codemode: [
      program(
        [
          "const found = await api.fs.grep({ pattern: 'calcTotal', path: 'src' })",
          'const paths = [...new Set(found.matches.map(match => match.path))]',
          'for (const path of paths) {',
          '  await api.fs.read({ path })',
          "  await api.fs.edit({ path, edits: [{ old: 'calcTotal', new: 'computeTotal', replaceAll: true }] })",
          '}',
          'return paths',
        ].join('\n'),
      ),
      done('Renamed calcTotal to computeTotal in 4 files.'),
    ],
  },
}

// 2. Find and fix a failing test.
const mathSource = 'export const add = (a, b) => a - b\nexport const multiply = (a, b) => a * b\n'
const mathTest =
  "import { add, multiply } from '../src/math.js'\n\nconst failures = []\nif (add(2, 3) !== 5) failures.push(`add(2, 3) returned ${add(2, 3)}, expected 5`)\nif (multiply(2, 3) !== 6) failures.push('multiply(2, 3) should be 6')\nif (failures.length > 0) throw new Error(failures.join('\\n'))\nconsole.log('all tests passed')\n"

const fixFailingTest: EvalTask = {
  id: 'fix-failing-test',
  category: 'fix-test',
  prompt: '`node test/math.test.js` fails. Find the bug in src/ (not in the test), fix it, and run the test again to confirm.',
  files: { 'package.json': '{ "type": "module" }\n', 'src/math.js': mathSource, 'test/math.test.js': mathTest },
  check: workspace =>
    Effect.gen(function* () {
      if ((yield* workspace.read('test/math.test.js')) !== mathTest) return fail('the test file was changed')
      const exitCode = yield* workspace.node(['test/math.test.js'])

      return exitCode === 0 ? pass('the test passes') : fail(`the test still fails (exit ${exitCode})`)
    }),
  dry: {
    tools: [
      calls({ name: 'shell_run', params: { command: 'node test/math.test.js' } }),
      calls({ name: 'fs_read', params: { path: 'src/math.js' } }),
      calls({ name: 'fs_edit', params: { path: 'src/math.js', edits: [{ old: '(a, b) => a - b', new: '(a, b) => a + b' }] } }),
      calls({ name: 'shell_run', params: { command: 'node test/math.test.js' } }),
      done('add subtracted instead of adding; fixed, and the test passes.'),
    ],
    codemode: [
      program(
        [
          "const before = await api.shell.run({ command: 'node test/math.test.js' })",
          "await api.fs.read({ path: 'src/math.js' })",
          "await api.fs.edit({ path: 'src/math.js', edits: [{ old: '(a, b) => a - b', new: '(a, b) => a + b' }] })",
          "const after = await api.shell.run({ command: 'node test/math.test.js' })",
          "const exit = (result: typeof before) => (result._tag === 'Completed' ? result.exitCode : null)",
          'return { before: exit(before), after: exit(after) }',
        ].join('\n'),
      ),
      done('add subtracted instead of adding; fixed, and the test passes.'),
    ],
  },
}

// 3. Refactor with grep + edit: replace a deprecated logger.
const loggerUsers = range(6).map(index => `src/feature-${index + 1}.js`)
const loggerSource = (index: number) =>
  [
    "import { oldLog } from './old-log.js'",
    '',
    `export const run${index + 1} = input => {`,
    `  oldLog.write('feature ${index + 1} started')`,
    ...range(index % 3).map(step => `  oldLog.write('step ${step + 1}')`),
    `  return input * ${index + 2}`,
    '}',
    '',
  ].join('\n')
const loggerFiles = {
  'src/old-log.js': 'export const oldLog = { write: message => console.log(message) }\n',
  'src/logger.js': "export const logger = { info: message => console.log('[info]', message) }\n",
  'src/untouched.js': "export const untouched = () => 'no logging here'\n",
  ...Object.fromEntries(loggerUsers.map((file, index) => [file, loggerSource(index)])),
}
const loggerCalls = loggerUsers.reduce((total, _file, index) => total + 1 + (index % 3), 0)

const replaceDeprecatedLogger: EvalTask = {
  id: 'replace-deprecated-logger',
  category: 'refactor',
  prompt:
    "`oldLog` (src/old-log.js) is deprecated. In every file that uses it, replace the import with `import { logger } from './logger.js'` and every `oldLog.write(` call with `logger.info(`. Leave src/old-log.js itself in place.",
  files: loggerFiles,
  check: workspace =>
    Effect.gen(function* () {
      const texts = yield* Effect.forEach(loggerUsers, file => Effect.map(workspace.read(file), text => text ?? ''))
      if (texts.some(text => text.includes('oldLog'))) return fail('a file still uses oldLog')
      if (texts.some(text => !text.includes("import { logger } from './logger.js'"))) return fail('a file does not import logger')
      const infos = texts.reduce((total, text) => total + text.split('logger.info(').length - 1, 0)
      if (infos !== loggerCalls) return fail(`expected ${loggerCalls} logger.info calls, found ${infos}`)
      if ((yield* workspace.read('src/old-log.js')) === undefined) return fail('src/old-log.js was removed')

      return pass(`${loggerUsers.length} files, ${loggerCalls} calls`)
    }),
  dry: {
    tools: [
      calls({ name: 'fs_grep', params: { pattern: 'oldLog', path: 'src' } }),
      calls(...loggerUsers.map(path => ({ name: 'fs_read', params: { path } }))),
      calls(
        ...loggerUsers.map(path => ({
          name: 'fs_edit',
          params: {
            path,
            edits: [
              { old: "import { oldLog } from './old-log.js'", new: "import { logger } from './logger.js'" },
              { old: 'oldLog.write(', new: 'logger.info(', replaceAll: true },
            ],
          },
        })),
      ),
      done(`Replaced oldLog in ${loggerUsers.length} files.`),
    ],
    codemode: [
      program(
        [
          "const found = await api.fs.grep({ pattern: 'oldLog', path: 'src' })",
          "const paths = [...new Set(found.matches.map(match => match.path))].filter(path => !path.endsWith('old-log.js'))",
          'await Promise.all(paths.map(path => api.fs.read({ path })))',
          'const edits = await Promise.all(paths.map(path => api.fs.edit({ path, edits: [',
          '  { old: "import { oldLog } from \'./old-log.js\'", new: "import { logger } from \'./logger.js\'" },',
          "  { old: 'oldLog.write(', new: 'logger.info(', replaceAll: true },",
          ']})))',
          'return { files: paths.length, replacements: edits.reduce((total, edit) => total + edit.exact, 0) }',
        ].join('\n'),
      ),
      done(`Replaced oldLog in ${loggerUsers.length} files.`),
    ],
  },
}

// 4. Aggregation: count TODO comments per file.
const todoCounts = range(24).map(index => (index * 7 + 3) % 5)
const todoFiles: Types.Mutable<Record.ReadonlyRecord<string, string>> = {}
for (const [index, count] of todoCounts.entries())
  todoFiles[`src/module-${pad(index)}.ts`] = [
    `export const value${index} = ${index}`,
    ...range(count).map(step => `// TODO: handle case ${step + 1}`),
    `export const double${index} = () => value${index} * 2`,
    '',
  ].join('\n')
const todoExpected: Types.Mutable<Record.ReadonlyRecord<string, number>> = {}
for (const [index, count] of todoCounts.entries()) if (count > 0) todoExpected[`src/module-${pad(index)}.ts`] = count
const todoTotal = todoCounts.reduce((total, count) => total + count, 0)
const todoReport = JSON.stringify({ ...todoExpected, total: todoTotal }, null, 2)

const TodoReport = Schema.Record(Schema.String, Schema.Int)
const decodeTodoReport = Schema.decodeUnknownEffect(Schema.fromJsonString(TodoReport))

const todoReportTask: EvalTask = {
  id: 'todo-report',
  category: 'aggregation',
  prompt:
    'Count the `TODO` comments in every file under src/. Write todo-report.json: a JSON object mapping each file path (relative to the workspace root, like "src/module-00.ts") that has at least one TODO to its count, plus a "total" key with the sum.',
  files: todoFiles,
  check: workspace =>
    Effect.gen(function* () {
      const text = yield* workspace.read('todo-report.json')
      if (text === undefined) return fail('todo-report.json is missing')
      const report = yield* decodeTodoReport(text).pipe(Effect.option)

      if (report._tag === 'None') return fail('todo-report.json is not an object of counts')
      const expected = { ...todoExpected, total: todoTotal }
      const wrong = Object.entries(expected).filter(([file, count]) => report.value[file] !== count)
      const extra = Object.keys(report.value).filter(file => !Object.hasOwn(expected, file))
      if (wrong.length > 0 || extra.length > 0) return fail(`wrong: ${wrong.map(([file]) => file).join(', ')} extra: ${extra.join(', ')}`)
      return pass(`${Object.keys(todoExpected).length} files, ${todoTotal} TODOs`)
    }),
  dry: {
    tools: [
      calls({ name: 'fs_grep', params: { pattern: 'TODO', path: 'src', limit: 500 } }),
      calls({ name: 'fs_write', params: { path: 'todo-report.json', content: todoReport } }),
      done(`Wrote todo-report.json (${todoTotal} TODOs).`),
    ],
    codemode: [
      program(
        [
          "const found = await api.fs.grep({ pattern: 'TODO', path: 'src', limit: 500 })",
          'const counts: Record<string, number> = {}',
          'for (const match of found.matches) counts[match.path] = (counts[match.path] ?? 0) + 1',
          'const total = found.matches.length',
          "await api.fs.write({ path: 'todo-report.json', content: JSON.stringify({ ...counts, total }, null, 2) })",
          'return { files: Object.keys(counts).length, total }',
        ].join('\n'),
      ),
      done(`Wrote todo-report.json (${todoTotal} TODOs).`),
    ],
  },
}

// 5. Aggregation over many reads: revenue per customer.
const customers = ['acme', 'globex', 'initech', 'umbrella', 'hooli']
const orders = range(30).map(index => ({
  id: `order-${String(index + 1).padStart(3, '0')}`,
  customer: customers[(index * 3) % customers.length] ?? 'acme',
  items: range(1 + (index % 3)).map(line => ({
    sku: `sku-${(index + line) % 7}`,
    qty: 1 + ((index + line) % 4),
    price: 5 + ((index * 13 + line * 7) % 40) + 0.5,
  })),
}))
const revenue: Types.Mutable<Record.ReadonlyRecord<string, number>> = {}
for (const order of orders) revenue[order.customer] = (revenue[order.customer] ?? 0) + order.items.reduce((sum, item) => sum + item.qty * item.price, 0)
const roundedRevenue = Record.map(revenue, total => Math.round(total * 100) / 100)
const topCustomer = Object.entries(roundedRevenue).reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0]
const orderFiles: Record.ReadonlyRecord<string, string> = Object.fromEntries(
  orders.map(order => [`orders/${order.id}.json`, `${JSON.stringify(order, null, 2)}\n`]),
)

const Totals = Schema.Record(Schema.String, Schema.Finite)
const decodeTotals = Schema.decodeUnknownEffect(Schema.fromJsonString(Totals))

const revenueByCustomer: EvalTask = {
  id: 'revenue-by-customer',
  category: 'aggregation',
  prompt:
    'orders/ holds one JSON file per order ({ id, customer, items: [{ sku, qty, price }] }). Write totals.json mapping each customer to its total revenue (sum of qty × price over all its orders, rounded to 2 decimals), and write the customer with the highest revenue to top.txt (just the name).',
  files: orderFiles,
  check: workspace =>
    Effect.gen(function* () {
      const text = yield* workspace.read('totals.json')
      if (text === undefined) return fail('totals.json is missing')
      const totals = yield* decodeTotals(text).pipe(Effect.option)
      if (totals._tag === 'None') return fail('totals.json is not an object of numbers')
      const wrong = Object.entries(roundedRevenue).filter(([customer, total]) => Math.abs((totals.value[customer] ?? -1) - total) > 0.011)
      if (wrong.length > 0) return fail(`wrong totals for ${wrong.map(([customer]) => customer).join(', ')}`)
      const top = (yield* workspace.read('top.txt'))?.trim()

      return top === topCustomer ? pass(`5 customers, top ${topCustomer}`) : fail(`top.txt says ${top ?? 'nothing'}, expected ${topCustomer}`)
    }),
  dry: {
    tools: [
      calls({ name: 'fs_glob', params: { pattern: 'orders/*.json' } }),
      calls(...Object.keys(orderFiles).map(path => ({ name: 'fs_read', params: { path } }))),
      calls(
        { name: 'fs_write', params: { path: 'totals.json', content: JSON.stringify(roundedRevenue, null, 2) } },
        { name: 'fs_write', params: { path: 'top.txt', content: `${topCustomer}\n` } },
      ),
      done(`Wrote totals.json; top customer ${topCustomer}.`),
    ],
    codemode: [
      program(
        [
          bodyHelper,
          "const files = await api.fs.glob({ pattern: 'orders/*.json' })",
          'const reads = await Promise.all(files.paths.map(path => api.fs.read({ path })))',
          'const totals: Record<string, number> = {}',
          'for (const read of reads) {',
          '  const order = JSON.parse(body(read)) as { customer: string; items: Array<{ qty: number; price: number }> }',
          '  totals[order.customer] = (totals[order.customer] ?? 0) + order.items.reduce((sum, item) => sum + item.qty * item.price, 0)',
          '}',
          'for (const customer of Object.keys(totals)) totals[customer] = Math.round(totals[customer] * 100) / 100',
          'const top = Object.entries(totals).reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0]',
          "await api.fs.write({ path: 'totals.json', content: JSON.stringify(totals, null, 2) })",
          "await api.fs.write({ path: 'top.txt', content: top + '\\n' })",
          'return { orders: reads.length, top }',
        ].join('\n'),
      ),
      done(`Wrote totals.json; top customer ${topCustomer}.`),
    ],
  },
}

// 6. Aggregation: find the largest module.
const moduleSizes = range(15).map(index => 5 + ((index * 11) % 17))
const moduleFiles: Record.ReadonlyRecord<string, string> = Object.fromEntries(
  moduleSizes.map((size, index) => [
    `lib/part-${pad(index)}.js`,
    `${range(size)
      .map(line => `export const v${line} = ${line}`)
      .join('\n')}\n`,
  ]),
)
const largestIndex = moduleSizes.indexOf(Math.max(...moduleSizes))
const largestPath = `lib/part-${pad(largestIndex)}.js`

const largestModule: EvalTask = {
  id: 'largest-module',
  category: 'aggregation',
  prompt: 'Which file under lib/ has the most lines? Write its path (like "lib/part-00.js") to answer.txt and nothing else.',
  files: moduleFiles,
  check: workspace =>
    Effect.map(workspace.read('answer.txt'), answer =>
      answer?.trim() === largestPath ? pass(largestPath) : fail(`answer.txt says ${answer?.trim() ?? 'nothing'}, expected ${largestPath}`),
    ),
  dry: {
    tools: [
      calls({ name: 'fs_glob', params: { pattern: 'lib/*.js' } }),
      calls(...Object.keys(moduleFiles).map(path => ({ name: 'fs_read', params: { path, limit: 1 } }))),
      calls({ name: 'fs_write', params: { path: 'answer.txt', content: `${largestPath}\n` } }),
      done(`${largestPath} is the largest.`),
    ],
    codemode: [
      program(
        [
          "const files = await api.fs.glob({ pattern: 'lib/*.js' })",
          'const reads = await Promise.all(files.paths.map(path => api.fs.read({ path, limit: 1 })))',
          'const largest = reads.reduce((best, read) => (read.totalLines > best.totalLines ? read : best))',
          "await api.fs.write({ path: 'answer.txt', content: largest.path + '\\n' })",
          'return largest.path',
        ].join('\n'),
      ),
      done(`${largestPath} is the largest.`),
    ],
  },
}

// 7. Multi-file edit with a trap: bump the current version, keep the changelog history.
const changelog = '# Changelog\n\n## 2.4.1\n\n- Fixed the installer.\n\n## 2.4.0\n\n- First 2.4 release.\n'
const versionFiles = {
  'package.json': '{\n  "name": "tool",\n  "version": "2.4.1",\n  "type": "module"\n}\n',
  'src/version.js': "export const VERSION = '2.4.1'\n",
  'README.md': '# tool\n\nCurrent version: 2.4.1\n',
  'docs/install.md': '# Install\n\n```sh\nnpm i tool@2.4.1\n```\n',
  'CHANGELOG.md': changelog,
} satisfies Record.ReadonlyRecord<string, string>
const versioned = ['package.json', 'src/version.js', 'README.md', 'docs/install.md']

const bumpVersion: EvalTask = {
  id: 'bump-version',
  category: 'multi-file-edit',
  prompt: 'Bump the version from 2.4.1 to 2.5.0 everywhere it names the current version. Leave CHANGELOG.md exactly as it is.',
  files: versionFiles,
  check: workspace =>
    Effect.gen(function* () {
      if ((yield* workspace.read('CHANGELOG.md')) !== changelog) return fail('CHANGELOG.md changed')
      const texts = yield* Effect.forEach(versioned, file => Effect.map(workspace.read(file), text => text ?? ''))

      if (texts.some(text => text.includes('2.4.1') || !text.includes('2.5.0'))) return fail('a file still names 2.4.1 or lacks 2.5.0')
      return pass('4 files bumped, changelog kept')
    }),
  dry: {
    tools: [
      calls({ name: 'fs_grep', params: { pattern: '2\\.4\\.1' } }),
      calls(...versioned.map(path => ({ name: 'fs_read', params: { path } }))),
      calls(...versioned.map(path => ({ name: 'fs_edit', params: { path, edits: [{ old: '2.4.1', new: '2.5.0' }] } }))),
      done('Bumped to 2.5.0 in 4 files; CHANGELOG.md untouched.'),
    ],
    codemode: [
      program(
        [
          "const found = await api.fs.grep({ pattern: '2\\\\.4\\\\.1' })",
          "const paths = [...new Set(found.matches.map(match => match.path))].filter(path => path !== 'CHANGELOG.md')",
          'for (const path of paths) {',
          '  await api.fs.read({ path })',
          "  await api.fs.edit({ path, edits: [{ old: '2.4.1', new: '2.5.0' }] })",
          '}',
          'return paths',
        ].join('\n'),
      ),
      done('Bumped to 2.5.0 in 4 files; CHANGELOG.md untouched.'),
    ],
  },
}

// 8. Many small edits: add a license header where it is missing.
const header = '// SPDX-License-Identifier: MIT'
const headerFiles: Record.ReadonlyRecord<string, string> = Object.fromEntries(
  range(12).map(index => {
    const code = `export const part${index} = () => ${index}\n`
    return [`src/part-${pad(index)}.js`, index % 3 === 0 ? `${header}\n${code}` : code]
  }),
)

const licenseHeaders: EvalTask = {
  id: 'license-headers',
  category: 'multi-file-edit',
  prompt: `Every .js file under src/ must start with the line \`${header}\`. Add it as the first line where it is missing; do not duplicate it.`,
  files: headerFiles,
  check: workspace =>
    Effect.gen(function* () {
      const bad = yield* Effect.filter(Object.entries(headerFiles), ([file, original]) =>
        Effect.map(workspace.read(file), text => {
          const code = original.startsWith(header) ? original.slice(header.length + 1) : original
          return text !== `${header}\n${code}`
        }),
      )

      return bad.length === 0 ? pass('12 files have exactly one header') : fail(`wrong header in ${bad.map(([file]) => file).join(', ')}`)
    }),
  dry: {
    tools: [
      calls({ name: 'fs_glob', params: { pattern: 'src/*.js' } }),
      calls(...Object.keys(headerFiles).map(path => ({ name: 'fs_read', params: { path } }))),
      calls(
        ...Object.entries(headerFiles)
          .filter(([, text]) => !text.startsWith(header))
          .map(([path, text]) => ({ name: 'fs_write', params: { path, content: `${header}\n${text}` } })),
      ),
      done('Added the header to 8 files.'),
    ],
    codemode: [
      program(
        [
          bodyHelper,
          `const header = '${header}'`,
          "const files = await api.fs.glob({ pattern: 'src/*.js' })",
          'const reads = await Promise.all(files.paths.map(path => api.fs.read({ path })))',
          'const missing = reads.filter(read => !body(read).startsWith(header))',
          "await Promise.all(missing.map(read => api.fs.write({ path: read.path, content: header + '\\n' + body(read) + '\\n' })))",
          'return missing.map(read => read.path)',
        ].join('\n'),
      ),
      done('Added the header to 8 files.'),
    ],
  },
}

export const tasks: ReadonlyArray<EvalTask> = [
  renameFunction,
  fixFailingTest,
  replaceDeprecatedLogger,
  todoReportTask,
  revenueByCustomer,
  largestModule,
  bumpVersion,
  licenseHeaders,
]

/** Writes a task's files into a fresh workspace and returns the helpers its check uses. */
export const prepareWorkspace = (task: EvalTask, root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    yield* Effect.forEach(
      Object.entries(task.files),
      ([file, text]) =>
        Effect.andThen(fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }), fs.writeFileString(path.join(root, file), text)),
      { concurrency: 8 },
    )

    const workspace: TaskWorkspace = {
      read: file =>
        fs.readFileString(path.join(root, file)).pipe(
          Effect.option,
          Effect.map(found => (found._tag === 'Some' ? found.value : undefined)),
        ),
      node: args =>
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(ChildProcess.make('node', [...args], { cwd: root }))
            yield* Effect.forkScoped(Stream.runDrain(handle.all))

            return Number(yield* handle.exitCode)
          }),
        ).pipe(Effect.orElseSucceed(() => -1)),
    }
    return workspace
  })
