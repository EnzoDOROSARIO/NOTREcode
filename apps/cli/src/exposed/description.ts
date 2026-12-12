import type { GeneratedCommand } from './plan.ts'

/** The title, or the description's first sentence: the one line help and `notre guide commands` list. */
export const summaryOf = (command: GeneratedCommand) => {
  const text = command.exposed.title ?? command.exposed.description
  const end = text.search(/\.(?:\s|$)/u)
  return end === -1 ? text : text.slice(0, end + 1)
}

export const jsonShape = (operationId: string) => `the operation's encoded output (\`notre ops describe ${operationId}\` has its schema)`
