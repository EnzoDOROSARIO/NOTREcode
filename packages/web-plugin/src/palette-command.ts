import { Schema } from 'effect'

/**
 * A palette row's or a key's command: the id the controller looks up, and the input it decodes. The row and the tool call
 * that stand for one action carry the same pair, which is what makes a replayed palette log and a replayed WebMCP log
 * reach the same frame. Kept apart from the command catalogue so the shell's Model names it without loading the catalogue.
 */
export const PaletteCommand = Schema.Struct({ id: Schema.String, input: Schema.Json })
export type PaletteCommand = typeof PaletteCommand.Type

/** The command id of an action name: `page.<name>`, the name WebMCP registers its tool under. */
export const pageCommandId = (name: string) => `page.${name}`
