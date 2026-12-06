import { isNotExposed } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'

export { describeError, explainError } from '@maocode/web-plugin/errors'
export type { DescribedError } from '@maocode/web-plugin/errors'

/**
 * A read this page's credential may not make (a guest's page, a narrowed token) draws nothing: `quiet`, never the
 * refusal's red line, since the person can do nothing about it. Any other failure is said in the page's words.
 */
export const unlessNotExposed = <A>(error: unknown, options: { readonly quiet: A; readonly failed: (said: string) => A }): A =>
  isNotExposed(error) ? options.quiet : options.failed(describeError(error))
