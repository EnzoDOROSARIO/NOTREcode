import { Schema } from 'effect'

/**
 * The link parameters a plugin's island opens on (the thread a link names), declared on its `IslandModule.urlParams`
 * with `PluginUrl.declare`. The host namespaces them (`p.<plugin>.<name>`), reads them once as the island loads and hands
 * them to it through `IslandParams`, under the panel's own params. A view's shareable filter, sort and search are
 * `PanelUrl` state (`./url-state.ts`), which each panel reads and writes under its own names.
 */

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
}
