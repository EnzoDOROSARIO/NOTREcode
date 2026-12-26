import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect } from 'effect'
import * as parser from 'oxc-parser'
import { ModuleCut, type Outline, type Taken } from '../../plugins/project-checks/src/module-units.ts'
import { treeRule, type TreeFile } from '../../tooling/tree-rules/rule.ts'
import { TreeRules } from '../../tooling/tree-rules/tree.ts'

const today = ({ path, text }: TreeFile) => ModuleCut.outline(parser, path, text)

// Corpus experiment only. A matching line could also be inside a comment or a template.
const simple = (file: TreeFile): Outline | undefined => {
  const sources = new Set<string>()
  const taken: Taken[] = []
  const lines = /^import (type )?\{ ([\w ,]+) \} from '([^'\\\n]+)'\r?$|\bimport\b|\bexport\s+(?!const\b|function\b|class\b|interface\b|type\s+\w)/gmu
  for (const [, type, clause, source] of file.text.matchAll(lines)) {
    if (!source || !clause) return today(file)
    if (type) continue
    for (const binding of clause.split(', ')) {
      if (binding.startsWith('type ')) continue
      const [name, local = name] = binding.split(' as ')
      if (!name || !local || /\W/u.test(name + local)) return today(file)
      sources.add(source)
      taken.push({ source, name, local })
    }
  }
  // A script without module syntax may be a function body with a top-level return.
  return taken.length === 0 ? today(file) : { taken, sources, computed: false }
}

const scripts = treeRule({ id: 'scripts', reads: path => /\.[cm]?[jt]sx?$/u.test(path), scan: (file: TreeFile) => file })

const compare = Effect.gen(function* () {
  const tree = yield* TreeRules.read(import.meta.dirname + '/../..', [scripts])
  if (tree.unreadable.length > 0) throw new Error(`Unreadable paths: ${tree.unreadable.join(', ')}`)
  const files = [...tree.factsOf(scripts).values()]
  if (files.length === 0) throw new Error('No scripts found. Check the repository root.')
  const run = (scan: typeof today) => {
    const start = performance.now()
    const results = files.map(scan)
    const ms = performance.now() - start
    const bytes = results.map(row => JSON.stringify(row && [row.taken, [...row.sources], row.computed]) ?? 'undefined')
    return { ms, bytes }
  }
  const baseline = run(today)
  const candidate = run(simple)
  const second = run(simple)
  const last = run(today)
  const differences = files.filter((_, index) => [candidate, second, last].some(result => baseline.bytes[index] !== result.bytes[index]))
  console.log({ files: files.length, today: [baseline.ms, last.ms], simple: [candidate.ms, second.ms] })
  if (differences.length > 0) throw new Error(`Different outlines in ${differences.map(file => file.path).join(', ')}`)
})

await Effect.runPromise(compare.pipe(Effect.provide(NodeServices.layer)))
