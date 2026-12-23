import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Record } from 'effect'
import { TestSelectCore } from '../src/test-select.ts'

/**
 * A changed shell or Python file selects the unit files that run it in a child process, which no import and no read
 * trace names (2026-12-23: an edit of `land-git.sh` left out the tests that start it through a stub, and one of
 * `gate-clock.sh` the test whose module names the script and hands it to another module to spawn).
 */

const root = '/checkout'

const spawner = `import { ChildProcess } from 'effect/process'\nexport const start = (argv) => ChildProcess.make(argv[0], argv.slice(1))\n`

const sources = {
  'queue/land.sh': `#!/bin/bash\nfinish() { exit 124; }\n`,
  'queue/test/stub.sh': `#!/bin/bash\n. "$(cd "$(dirname "$0")/.." && pwd)/land.sh"\n`,
  'queue/test/outer.sh': `#!/bin/bash\nbash "$(dirname "$0")/stub.sh"\n`,
  'queue/test/note.sh': `#!/bin/bash\n# the lander is land.sh\necho note\n`,
  'queue/tool.py': `import json, helper as h\nfrom .shared.names import label\n`,
  'queue/helper.py': `value = 1\n`,
  'queue/shared/names.py': `label = 'a'\n`,
  'queue/clock.ts': `export const script = \`\${import.meta.dirname}/land.sh\`\n`,
  'queue/runner.ts': spawner,
  // Starts the stub, which sources the changed program.
  'queue/test/stub.test.ts': `import { start } from '../runner.ts'\nstart(['bash', new URL('./stub.sh', import.meta.url).pathname])\n`,
  // One program further away.
  'queue/test/outer.test.ts': `import { start } from '../runner.ts'\nstart(['bash', new URL('./outer.sh', import.meta.url).pathname])\n`,
  // One module names the program, another one starts it.
  'queue/test/clock.test.ts': `import { script } from '../clock.ts'\nimport { start } from '../runner.ts'\nstart(['bash', script])\n`,
  // Names the program and starts nothing: the trace answers for its reads.
  'queue/test/named.test.ts': `import { script } from '../clock.ts'\nexport const name = script\n`,
  // Starts a program that mentions the changed one in a comment.
  'queue/test/note.test.ts': `import { start } from '../runner.ts'\nstart(['bash', new URL('./note.sh', import.meta.url).pathname])\n`,
  // Starts a Python program, which imports two others by module name.
  'queue/test/python.test.ts': `import { start } from '../runner.ts'\nstart(['python3', new URL('../tool.py', import.meta.url).pathname])\n`,
  // Reads every program in process, as the tree rules do, so the trace does name a reader of each.
  'queue/test/tree.test.ts': `export const folder = process.cwd()\n`,
  // Hands the program's own path to a helper, which finds the checkout and starts it.
  'queue/parts.ts': `import { ChildProcess } from 'effect/process'\nexport const stubIn = (name) => ChildProcess.make('bash', [new URL(name, import.meta.url).pathname])\n`,
  'queue/test/handed.test.ts': `import { stubIn } from '../parts.ts'\nstubIn('./test/note.sh')\n`,
  // Starts something else.
  'queue/test/other.test.ts': `import { start } from '../runner.ts'\nstart(['true', import.meta.dirname])\n`,
}

const loaded = {
  'queue/test/stub.test.ts': ['queue/runner.ts'],
  'queue/test/outer.test.ts': ['queue/runner.ts'],
  'queue/test/clock.test.ts': ['queue/clock.ts', 'queue/runner.ts'],
  'queue/test/named.test.ts': ['queue/clock.ts'],
  'queue/test/note.test.ts': ['queue/runner.ts'],
  'queue/test/python.test.ts': ['queue/runner.ts'],
  'queue/test/handed.test.ts': ['queue/parts.ts'],
  'queue/test/other.test.ts': ['queue/runner.ts'],
  'queue/test/tree.test.ts': [],
}

const texts = new Map(Object.entries(sources))
const read = Object.keys(sources).filter(file => !file.endsWith('.ts'))

const modules = Object.keys(sources).filter(file => file.endsWith('.ts'))
const record = JSON.stringify({
  projects: {
    unit: {
      modules,
      files: Record.map(loaded, (deps, file) => ({ deps: [file, ...deps].map(dep => modules.indexOf(dep)) })),
    },
  },
})

const trace = JSON.stringify({
  version: 1,
  files: Object.fromEntries(Object.keys(loaded).map(file => [file, { read: file.endsWith('tree.test.ts') ? read : [], listed: [], probed: [] }])),
})

const selected = Effect.fnUntraced(function* (path: string) {
  const answer = yield* TestSelectCore.answer({
    root,
    changes: [{ status: 'M', path }],
    records: yield* TestSelectCore.foldRecords({ cwd: root, texts: [record] }),
    traces: TestSelectCore.foldTraces({ merged: Option.some(trace), files: [] }),
    universe: Effect.succeed(Object.keys(loaded)),
    text: file => Effect.succeed(texts.get(file.slice(root.length + 1)) ?? ''),
    after: () => Effect.succeed(Option.some('exit 125\n')),
    before: () => Effect.succeed(Option.some('exit 124\n')),
  })
  assert.strictEqual(answer._tag, 'Selected')

  return answer._tag === 'Selected' ? answer.files.map(file => file.slice('queue/test/'.length, -'.test.ts'.length)) : []
}, Effect.provide(NodeServices.layer))

describe('the unit files a changed program reaches', () => {
  it.effect('follows the programs that name it, and a module that names it for another one to start', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* selected('queue/land.sh'), ['clock', 'outer', 'stub', 'tree'])
    }),
  )

  it.effect('follows a Python program to the modules it imports by name', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* selected('queue/helper.py'), ['python', 'tree'])
      assert.deepStrictEqual(yield* selected('queue/shared/names.py'), ['python', 'tree'])
    }),
  )

  it.effect('follows a path a test names relative to itself and hands to a helper', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* selected('queue/test/note.sh'), ['handed', 'note', 'tree'])
    }),
  )

  it.effect('leaves the tests of a program further down alone when the one on top changes', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* selected('queue/test/outer.sh'), ['outer', 'tree'])
    }),
  )
})
