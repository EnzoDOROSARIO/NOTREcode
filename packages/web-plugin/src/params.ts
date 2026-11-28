import { Schema } from 'effect'

/**
 * The URL parameters a plugin's own UI owns, declared on its `IslandModule.urlParams` with `PluginUrl.declare`: one
 * Effect Schema for the whole set, each field carrying the value an absent parameter means, so the declaration says the
 * names, the accepted values and the defaults once, where the page's `url-state.ts` says the same for its own
 * parameters. The host namespaces them (`p.<plugin>.<name>`) so two plugins and the page never collide, hands the text
 * the address bar carries to the island through `IslandParams` (the island decodes it with the declared schemas), and
 * keeps a parameter it does not own untouched. A plugin writes a change through the page's typed URL-state API, never
 * through `location` or `history`.
 */

/** A plugin's declared parameter values as the address bar carries them: names left out are absent. */
export type PluginUrlValues = Readonly<Record<string, string>>

export class PluginUrl {
  /** Declares a plugin UI's URL parameters from its field schemas, each field's default included in the field. */
  static declare<Fields extends Schema.Struct.Fields>(fields: Fields): Schema.Struct<Fields> {
    return Schema.Struct(fields)
  }

  /** The name one plugin parameter is written under in the address bar: `p.health.tab`. */
  static nameOf(options: { readonly plugin: string; readonly name: string }): string {
    return `p.${options.plugin}.${options.name}`
  }

  /** The names one declaration owns, in declaration order. */
  static namesOf(options: { readonly plugin: string; readonly params: Schema.Struct<Schema.Struct.Fields> }): ReadonlyArray<string> {
    return Object.keys(options.params.fields).map(name => PluginUrl.nameOf({ plugin: options.plugin, name }))
  }

  /** What one search string carries for one plugin: the declared names the address bar sets, and nothing else. */
  static read(options: { readonly plugin: string; readonly params: Schema.Struct<Schema.Struct.Fields>; readonly search: string }) {
    const search = new URLSearchParams(options.search)
    const carried: Record<string, string> = {}
    for (const name of Object.keys(options.params.fields)) {
      const value = search.get(PluginUrl.nameOf({ plugin: options.plugin, name }))
      if (value !== null) carried[name] = value
    }
    return carried
  }

  /**
   * The patch that writes a plugin's parameters: a declared value replaces its name, an empty one removes it, and an
   * absent field keeps the value the address bar already carries, so a partial change never drops a parameter the plugin
   * did not touch.
   */
  static patch(options: { readonly plugin: string; readonly values: PluginUrlValues }) {
    return Object.fromEntries(
      Object.entries(options.values).map(([name, value]) => [PluginUrl.nameOf({ plugin: options.plugin, name }), value === '' ? null : value]),
    )
  }
}
