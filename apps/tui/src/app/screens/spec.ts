/**
 * The TUI's screen contract, re-exported from `@maocode/cli-plugin/tui` so a core screen and a plugin screen implement
 * the same `ScreenSpec`: a plugin declares its screen in its manifest and ships the spec module (`./tui/<screen>`).
 */
export { ScreenSpecs } from '@maocode/cli-plugin/tui'
export type { ScreenRow, ScreenSpec } from '@maocode/cli-plugin/tui'
