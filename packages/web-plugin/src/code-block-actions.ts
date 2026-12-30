import type { CodeBlockAction } from '@notrecode/runtime-contracts/ui'
import type { Schema } from 'effect'
import { filledInput } from './menu-items.ts'

/**
 * The buttons plugins put in a fenced code block's bar (`CodeBlockAction`): the actions that claim its language, their
 * inputs filled from the block, in rank order. The shell names where the actions come from once at boot
 * (`page-registry.ts`); with none, a block has Copy only.
 */

/** One button ready to draw: its words, its icon, and the page command it runs (without `page.`) with `input`. */
export interface CodeBlockButton {
  readonly id: string
  readonly title: string
  readonly icon: string | undefined
  /** The operation a reach prepares before the press (`CodeBlockAction.prepares`), when the action declares one. */
  readonly prepares?: string | undefined
  readonly command: string
  readonly input: Readonly<Record<string, Schema.Json>>
}

/** What a block gives its actions: its code, its language as the fence names it, and the thread the text is in. */
interface CodeBlockFacts {
  readonly text: string
  readonly language: string
  readonly threadId: string
}

/** The buttons `actions` draw on a block: the ones claiming its language whose templates it fills, by rank, plugin and id. */
export const codeBlockButtons = (options: {
  readonly actions: ReadonlyArray<CodeBlockAction>
  readonly facts: CodeBlockFacts
}): ReadonlyArray<CodeBlockButton> => {
  const language = options.facts.language.toLowerCase()
  const facts = { text: options.facts.text, language, threadId: options.facts.threadId }
  return options.actions
    .filter(action => action.languages.includes(language))
    .toSorted((left, right) => (left.rank ?? 0) - (right.rank ?? 0) || `${left.plugin}:${left.id}`.localeCompare(`${right.plugin}:${right.id}`))
    .flatMap(action => {
      const input = filledInput(action.input, facts)
      return input === undefined
        ? []
        : [
            {
              id: `${action.plugin}/${action.id}`,
              title: action.title,
              icon: action.icon,
              ...(action.prepares === undefined ? {} : { prepares: action.prepares }),
              command: action.command.replace(/^page\./u, ''),
              input,
            },
          ]
    })
}

let source = (): ReadonlyArray<CodeBlockAction> => []

/** The `asks` whose answer said yes, as the plugin that named it read it (`answer`); empty before that, and outside a page. */
const answered = new Map<string, boolean>()

/** How often an answer changed, and who draws by it: an answer arrives after the first frame, and the bars redraw with it. */
let changes = 0
const readers = new Set<() => void>()

/**
 * The page's code block actions: the shell names the source once at boot; before that, and outside a page, there are none.
 * A `local` action is left out until the read it names answers yes (`localAsks`), so a button that opens a window on the
 * server's machine is never drawn where the call would be refused.
 */
export const pageCodeBlockActions = {
  buttons: (facts: CodeBlockFacts) =>
    codeBlockButtons({ actions: source().filter(action => action.local === undefined || answered.get(action.local.asks) === true), facts }),
  provide: (actions: () => ReadonlyArray<CodeBlockAction>): void => {
    source = actions
  },
  /** What a plugin's own page code read for its `local` ask (`terminal.apps` → its `here`): anything but true hides it. */
  answer: (asks: string, yes: boolean): void => {
    if (answered.get(asks) === yes) return
    answered.set(asks, yes)
    changes += 1
    for (const reader of readers) reader()
  },
  /** Rises by one with each answer that changed: what a view keeps to know its bars are out of date. */
  version: (): number => changes,
  /** Runs `reader` after each answer that changed, until the returned function is called. */
  subscribe: (reader: () => void): (() => void) => {
    readers.add(reader)
    return () => {
      readers.delete(reader)
    }
  },
}
