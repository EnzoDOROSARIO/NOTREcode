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
        : [{ id: `${action.plugin}/${action.id}`, title: action.title, icon: action.icon, command: action.command.replace(/^page\./u, ''), input }]
    })
}

let source = (): ReadonlyArray<CodeBlockAction> => []

/** The page's code block actions: the shell names the source once at boot; before that, and outside a page, there are none. */
export const pageCodeBlockActions = {
  buttons: (facts: CodeBlockFacts) => codeBlockButtons({ actions: source(), facts }),
  provide: (actions: () => ReadonlyArray<CodeBlockAction>): void => {
    source = actions
  },
}
