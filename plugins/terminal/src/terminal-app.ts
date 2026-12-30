import { Schema } from 'effect'

/** The names a terminal app has in the contracts: apart from `apps.ts`, which starts programs, so a page never loads that. */
export const TerminalAppId = Schema.Literals(['ghostty', 'iterm', 'terminal'])
export type TerminalAppId = typeof TerminalAppId.Type

/** The setting a person changes when the app they want is not the one found first. */
export const terminalAppSetting = 'plugins.builtin.terminal.config.app'

export class TerminalAppRefused extends Schema.TaggedError<TerminalAppRefused>()('TerminalAppRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}
