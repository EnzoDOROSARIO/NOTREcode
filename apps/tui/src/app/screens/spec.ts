/**
 * The TUI's screen contract, re-exported from `@notrecode/cli-plugin/tui` so a core screen and a plugin screen implement
 * the same `ScreenSpec`: a plugin declares its screen in its manifest and ships the spec module (`./tui/<screen>`).
 */
export { ScreenSpecs } from '@notrecode/cli-plugin/tui'
export type { ScreenRow, ScreenSpec } from '@notrecode/cli-plugin/tui'
