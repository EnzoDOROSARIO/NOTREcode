import { Schema } from 'effect'

/**
 * Strictest first: a project file may move the mode towards `ask`, never away from it. `full-access` is the
 * harness-wide "never ask" mode (tools, processes, code mode, MCP callers' writes); `full-auto` is its older name and
 * means the same.
 */
export const approvalModes = ['ask', 'auto-edit', 'full-auto', 'full-access'] as const
export const ApprovalMode = Schema.Literals(approvalModes)
export type ApprovalMode = typeof ApprovalMode.Type

export class ApprovalModes {
  /** Whether a mode lets every guarded call through unasked: `full-access`, or its alias `full-auto`. */
  static readonly isFullAccess = (mode: string) => mode === 'full-access' || mode === 'full-auto'
}
