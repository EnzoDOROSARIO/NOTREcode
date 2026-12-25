import { ApprovalModeNotSaved } from './contracts.ts'

/** Why a mode was not saved. Apart from the contract, which every client bundles, because only the server writes these. */
export class ModeNotSaved {
  static readonly from = (error: { readonly message: string }) =>
    new ApprovalModeNotSaved({
      message: `the approval mode was not saved, and the one before still holds: ${error.message}`,
      hint: 'Run `notre doctor` to check the installation folder, then set the mode again.',
    })

  /** A thread's own mode is one of its settings, and the plugin that keeps those is off. */
  static readonly withoutSettings = new ApprovalModeNotSaved({
    message: 'the approval mode was not saved, and the one before still holds: the settings plugin, which keeps a thread’s own mode, is off',
    hint: 'Run `notre plugins enable config`, then set the mode again. A project’s mode can be set without it.',
  })
}
