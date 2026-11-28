import { Option, Schema } from 'effect'

/**
 * The URL parameters a plugin's own UI owns, declared on its `IslandModule.urlParams` with `PluginUrl.declare`: one
 * Effect Schema for the whole set, each field carrying the value an absent parameter means, so the declaration says the
 * names, the accepted values and the defaults once, where the page's `url-state.ts` says the same for its own
 * parameters. The host namespaces them (`p.<plugin>.<name>`) so two plugins and the page never collide, hands the
 * decoded values to the island through `IslandParams`, and keeps a parameter it does not own untouched. A plugin writes
 * a change through the page's typed URL-state API, never through `location` or `history`.
 */

/**
 * Safety: `Schema.decodeUnknownOption` wants a schema whose decoding services are `never`, which a declaration's fields
 * satisfy (each decodes from text) but a generic `Schema.Struct<Schema.Struct.Fields>` cannot express. The decoded value
 * is the declaration's own record, so the record type is the only thing the cast adds.
 */
const decodeParams = Schema.decodeUnknownOption as (
  schema: Schema.Struct<Schema.Struct.Fields>,
) => (input: Record<string, string>) => Option.Option<Readonly<Record<string, unknown>>>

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

  /**
   * What one search string carries for one plugin: the declared values the address bar names, each absent one at its
   * declared default. `None` when the search cannot satisfy the declaration at all, so the host opens the panel with the
   * plugin's own defaults instead of failing the view.
   */
  static read(options: {
    readonly plugin: string
    readonly params: Schema.Struct<Schema.Struct.Fields>
    readonly search: string
  }): Option.Option<Readonly<Record<string, unknown>>> {
    const search = new URLSearchParams(options.search)
    const carried: Record<string, string> = {}
    for (const name of Object.keys(options.params.fields)) {
      const value = search.get(PluginUrl.nameOf({ plugin: options.plugin, name }))
      if (value !== null) carried[name] = value
    }
    return decodeParams(options.params)(carried)
  }

  /**
   * The patch that writes a plugin's parameters: a declared value replaces its name, an empty one removes it, and an
   * absent field keeps the value the address bar already carries, so a partial change never drops a parameter the plugin
   * did not touch.
   */
  static patch(options: { readonly plugin: string; readonly values: Readonly<Record<string, unknown>> }): Readonly<Record<string, string | null>> {
    return Object.fromEntries(
      Object.entries(options.values).map(([name, value]) => [
        PluginUrl.nameOf({ plugin: options.plugin, name }),
        value === undefined || value === '' ? null : typeof value === 'string' ? value : String(value),
      ]),
    )
  }
}
