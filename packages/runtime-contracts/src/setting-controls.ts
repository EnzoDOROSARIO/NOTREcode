/**
 * The names a `SettingControl` answers to: the slot its kind registers in, and the id the shell's own control has, so a
 * plugin stands in for it with `replace: settingControls.pickerId(kind)` or draws first with a lower `rank`.
 *
 * Its own module, not a `ui.ts` export: the shell registers its setting controls while the page boots, and importing
 * `ui.ts` for these two strings dragged its schemas, kernel contributions and status items into the initial chunk (web
 * bundle budget). `ui.ts` re-exports it, so plugin authors still read it from `@notrecode/runtime-contracts/ui`.
 */
export const settingControls = {
  /** The slot a `SettingControl` of `kind` registers in: what the settings form looks up for a field of that kind. */
  slot: (kind: string) => `setting.control:${kind}`,
  /**
   * The id of the shell's own control for `kind` (its IdPicker for `model`, `account` and `secret`): a plugin stands in
   * for it with `replace`, or draws first by declaring a lower `rank`.
   */
  pickerId: (kind: string) => `shell.id-picker:${kind}`,
}
