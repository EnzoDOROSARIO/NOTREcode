import type { InstructionMatch, InstructionReason } from './contracts.ts'

/** One line saying why a document loaded, for `explain`-style views and agent-facing context headers. */
export const describeReason = (document: { readonly reason: InstructionReason; readonly matched?: InstructionMatch }): string => {
  const reason = document.reason
  const base =
    reason._tag === 'GlobalRoot'
      ? `global instructions in ${reason.root}`
      : reason._tag === 'Ancestor'
        ? `project instructions in ${reason.directory}, on the way from the workspace root to ${reason.cwd}`
        : reason._tag === 'Nested'
          ? `directory instructions in ${reason.directory}, for touched path ${reason.touched}`
          : `imported by ${reason.by} (${reason.depth} ${reason.depth === 1 ? 'hop' : 'hops'})`
  return document.matched === undefined ? base : `${base}; applyTo ${document.matched.pattern} matched ${document.matched.path}`
}
