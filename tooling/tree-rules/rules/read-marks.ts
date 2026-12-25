import { Visitor } from 'oxc-parser'
import { lineReader, parseOnce } from '../parse.ts'
import { treeRule } from '../rule.ts'

/** What one source says of reads sent by name: the queries it defines, and the calls of its page code without the mark. */
export interface ReadMarks {
  readonly queries: ReadonlyArray<string>
  readonly unmarked: ReadonlyArray<{ readonly operation: string; readonly line: number }>
}

/**
 * The files whose unmarked reads stay for now, and how many each has (plans/work/repeated-work.md). The counts only
 * go down: mark the reads of a file and take its line away.
 */
const kept: ReadonlyMap<string, number> = new Map([
  ['plugins/agent-browser/src/ui/browser-panel.ts', 1],
  ['plugins/backlog/src/ui/start-route.ts', 1],
  ['plugins/bubblify/src/ui/bubbles.ts', 1],
  ['plugins/bubblify/src/ui/parts.ts', 1],
  ['plugins/code-intel/src/ui/problems.ts', 1],
  ['plugins/compositions/src/ui/operations.ts', 2],
  ['plugins/config/src/ui/history.ts', 1],
  ['plugins/config/src/ui/portable.ts', 1],
  ['plugins/config/src/ui/profiles.ts', 2],
  ['plugins/disk/src/ui/panel.ts', 1],
  ['plugins/drafts/src/ui/cursor-overlay.ts', 1],
  ['plugins/drop/src/ui/drop.ts', 3],
  ['plugins/inbox/src/ui/email.ts', 3],
  ['plugins/inspect/src/ui/inspect-panel.ts', 1],
  ['plugins/launcher/src/ui/launcher.ts', 1],
  ['plugins/paired-servers/src/ui/add-machine.ts', 4],
  ['plugins/plugin-manager/src/ui/onboarding.ts', 1],
  ['plugins/plugin-manager/src/ui/setup-first-visit.ts', 1],
  ['plugins/policies/src/ui/policies.ts', 1],
  ['plugins/runs/src/ui/elsewhere.ts', 1],
  ['plugins/runs/src/ui/run-chip.ts', 1],
  ['plugins/runs/src/ui/run-control-part.ts', 1],
  ['plugins/runs/src/ui/runs.ts', 1],
  ['plugins/runs/src/ui/waiting-question.ts', 2],
  ['plugins/secret-sharing/src/ui/secrets.ts', 1],
  ['plugins/secret-stores/src/ui/secrets.ts', 2],
  ['plugins/spaces/src/ui/spaces.ts', 1],
  ['plugins/threads/src/ui/anchored-paths.ts', 1],
  ['plugins/threads/src/ui/start-bar-component.ts', 2],
  ['plugins/tools-core/src/ui/folder-ask.ts', 1],
  ['plugins/triggers/src/ui/triggers.ts', 1],
  ['plugins/usage/src/ui/usage-model.ts', 6],
  ['plugins/web-auth/src/web/session.ts', 2],
])

const page = /^(?:apps\/web\/src\/web|packages\/web-plugin\/src|plugins\/[^/]+\/src\/(?:ui|web))\//u

const unmarkedIn = (path: string, text: string): ReadMarks['unmarked'] => {
  const calls: Array<{ readonly operation: string; readonly start: number }> = []
  new Visitor({
    CallExpression: ({ callee, arguments: given, start }) => {
      if (callee.type !== 'MemberExpression' || callee.property.type !== 'Identifier' || callee.property.name !== 'invokeById') return
      const [first, , options] = given
      if (first?.type !== 'Literal' || typeof first.value !== 'string') return
      if (options !== undefined && /\breadOnly: true\b/u.test(text.slice(options.start, options.end))) return
      calls.push({ operation: first.value, start })
    },
  }).visit(parseOnce(path, text).program)
  const lineOf = lineReader(text)

  return calls.map(({ operation, start }) => ({ operation, line: lineOf(start) }))
}

/**
 * The page's connection knows no contract for a call sent by name, so it takes one without `readOnly: true` for a write:
 * it is never joined with the same read under way, and it makes every answer the page shares count as old. One opened
 * thread sent `threads.access` four times for that reason.
 */
export const readMarks = treeRule({
  id: 'read-marks',
  reads: path => /^(?:apps|packages|plugins)\/[^/]+\/src\/.*\.ts$/u.test(path) && !path.endsWith('.gen.ts'),
  scan: ({ path, text }): ReadMarks | undefined => {
    const queries = [...text.matchAll(/\bid: '([^']+)',\s*(?:title: [^\n]*\s*)?kind: 'query'/gu)].map(match => match[1] ?? '')
    const unmarked = page.test(path) && text.includes('.invokeById(') ? unmarkedIn(path, text) : []

    return queries.length === 0 && unmarked.length === 0 ? undefined : { queries, unmarked }
  },
})

/** The files that send more unmarked reads than they may, each with its reads. */
export const unmarkedReads = (facts: ReadonlyMap<string, ReadMarks>, allowed: ReadonlyMap<string, number> = kept) => {
  const queries = new Set([...facts.values()].flatMap(each => each.queries))

  return [...facts].flatMap(([file, { unmarked }]) => {
    const reads = unmarked.filter(({ operation }) => queries.has(operation))
    if (reads.length <= (allowed.get(file) ?? 0)) return []
    const named = reads.map(({ operation, line }) => `${operation} (line ${line})`).join(', ')

    return [{ file, why: `sends ${named} by name without { readOnly: true }: the page takes it for a write and drops the answers it shares` }]
  })
}
