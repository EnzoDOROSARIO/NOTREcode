import type { PathOpener } from '@notrecode/runtime-contracts/ui'
import { Option, Record, type Schema } from 'effect'

/**
 * What opens a workspace file an answer links to (`PathOpener`): of the openers whose extensions claim the path, the one
 * with the highest priority, its input filled. The shell names where the openers come from once at boot
 * (`page-registry.ts`); with none, a path stays code.
 */

/** The opener that runs for a path: its words and the page command it runs with `input`. */
export interface PathOpening {
  readonly title: string
  readonly command: string
  readonly input: Record.ReadonlyRecord<string, Schema.Json>
}

/**
 * The facts a link gives: its path, its line when it names one (`src/a.ts:42`), the thread the answer is in, and the
 * revision the answer was written against when it carries one.
 */
interface PathFacts {
  readonly path: string
  readonly line: number | undefined
  readonly threadId: string
  readonly revision?: string | undefined
}

const factOf = (facts: PathFacts, name: string): string | number | undefined => {
  switch (name) {
    case 'path':
      return facts.path === '' ? undefined : facts.path
    case 'line':
      return facts.line
    case 'threadId':
      return facts.threadId === '' ? undefined : facts.threadId
    case 'revision':
      return facts.revision === '' ? undefined : facts.revision
    default:
      return undefined
  }
}

/** A value with its templates filled: a whole `{line}` stays a number; one naming a fact the link lacks is left out. */
const filled = (value: Schema.Json, facts: PathFacts): Option.Option<Schema.Json> => {
  if (typeof value !== 'string') return Option.some(value)
  const whole = /^\{([A-Za-z]+)\}$/u.exec(value)?.[1]
  if (whole !== undefined) {
    const fact = factOf(facts, whole)
    return fact === undefined ? Option.none() : Option.some(fact)
  }
  let missing = false
  const text = value.replace(/\{([A-Za-z]+)\}/gu, (_, name: string) => {
    const fact = factOf(facts, name)
    if (fact === undefined) missing = true
    return String(fact ?? '')
  })
  return missing ? Option.none() : Option.some(text)
}

const extensionOf = (path: string): string => {
  const name = path.split('/').at(-1) ?? ''
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/** The opener `openers` run for a link, or undefined when none claims its path. */
export const pathOpening = (options: { readonly openers: ReadonlyArray<PathOpener>; readonly facts: PathFacts }): PathOpening | undefined => {
  const extension = extensionOf(options.facts.path)
  const winner = options.openers
    .filter(opener => opener.extensions === undefined || opener.extensions.some(each => each.toLowerCase() === extension))
    .toSorted((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || `${left.plugin}:${left.id}`.localeCompare(`${right.plugin}:${right.id}`))[0]
  if (winner === undefined) return undefined
  const input = Record.getSomes(Record.map(winner.input, value => filled(value, options.facts)))
  return { title: winner.title, command: winner.command, input }
}

let source = (): ReadonlyArray<PathOpener> => []

/** The page's openers: the shell names the source once at boot; before that, and outside a page, there are none. */
export const pagePathOpeners = {
  opening: (facts: PathFacts) => pathOpening({ openers: source(), facts }),
  provide: (openers: () => ReadonlyArray<PathOpener>): void => {
    source = openers
  },
}
