import { Schema } from 'effect'

/**
 * A surface a plugin hosts (manifest `hosts`): the web UI, the terminal UI or the MCP server. Turning that plugin off
 * from the surface it hosts would pull the page out from under the person using it, so that surface offers no switch
 * for it and names the command to run from another one instead.
 */
export const PluginSurface = Schema.Literals(['web', 'tui', 'mcp'])
export type PluginSurface = typeof PluginSurface.Type

/** The command that turns a plugin off from a terminal, named where its own surface hides the switch. */
export const disableCommand = (id: string) => `notre plugins disable ${id}`
