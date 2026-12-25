import { Schema } from 'effect'

/**
 * Strictest first: a project file may move the mode towards `ask`, never away from it. `full-access` is the
 * harness-wide "never ask" mode (tools, processes, code mode, MCP callers' writes); `full-auto` is its older name and
 * means the same.
 */
export const approvalModes = ['ask', 'auto-edit', 'full-auto', 'full-access'] as const
export const ApprovalMode = Schema.Literals(approvalModes)
export type ApprovalMode = typeof ApprovalMode.Type

/** `full-auto` and `full-access` are one mode under two names, so they rank the same. */
const strictness = (mode: ApprovalMode) => (ApprovalModes.isFullAccess(mode) ? approvalModes.indexOf('full-auto') : approvalModes.indexOf(mode))

export class ApprovalModes {
  /** Whether a mode lets every guarded call through unasked: `full-access`, or its alias `full-auto`. */
  static readonly isFullAccess = (mode: string) => mode === 'full-access' || mode === 'full-auto'

  /**
   * Whether a mode a turn read lets its CLI run tools unasked (`ExternalProtocolArgs.fullAccess`). A turn that read no
   * mode does not: an unknown mode asks for nothing, so nothing it starts may run unasked.
   */
  static readonly allowsUnasked = (mode: ApprovalMode | null) => mode !== null && ApprovalModes.isFullAccess(mode)

  /** The one of two modes that asks more; the first when both ask the same. */
  static readonly stricter = (first: ApprovalMode, second: ApprovalMode) => (strictness(second) < strictness(first) ? second : first)
}
